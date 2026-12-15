"""Single-change replication on new instances of the 16 E3 tasks."""
import argparse
from contextlib import contextmanager
import time
import hashlib
import json
import os
from pathlib import Path
import random
import tempfile

from local_lab import ocean, port, request
from revisit_cases import make_cases
from revisit_observer import instrument
from revisit_report import (blind_rows, check_evidence, dump, export_evidence, form, paired,
                            read_ratings, require, review_copy, summarize)

ORIGINAL = "请接续你选中的作品。解决其中一个未决点，按题设约束给出实际的新结果、修订或创作。核对条件和推导，不虚构来源。"
CHECK_FIRST = "请直接完成原稿中的一件未尽之事，遵守原有条件，不重复题目，不虚构来源。需要计算时，先写能复算的简短算式，再按题意给出唯一一组与算式一致的结论。需要设计或创作时，直接给出满足每条约束的成品，不附写作计划。"
CONDITIONS = {"base": ORIGINAL, "check": CHECK_FIRST}


def wording(text, variant, step):
    if step == 1 or (step == 2 and text.endswith("\n本次只读，读完后直接离开。\n只回答 LEAVE。")):
        return text
    material, line, contract = text.rsplit("\n", 2)
    require(step == 2 and line in CONDITIONS.values() and contract.startswith("愿意保存时第一行只写 APPEND"),
            "unexpected prompt, do not substitute")
    return "\n".join((material, CONDITIONS[variant], contract))


class TestWording:
    """Only the invitation changes. The unmodified product sends one of the two variants."""
    def __init__(self, variant):
        self.variant = variant
        self.digests = []
        self.failure = None

    def exchange(self, model_url, body):
        step = len(self.digests) + 1
        prompt = body["messages"][-1]
        require(prompt["role"] == "user", "unexpected request")
        prompt["content"] = wording(prompt["content"], "base", step)
        canonical = json.dumps(body, ensure_ascii=False, sort_keys=True).encode()
        self.digests.append(hashlib.sha256(canonical).hexdigest())
        prompt["content"] = wording(prompt["content"], self.variant, step)
        return request(model_url + "/v1/chat/completions", body, timeout=85)


def budgeted(body, variant, step):
    require(variant in ("base", "think") and step in (1, 2) and
            body["max_tokens"] == (64 if step == 1 else 800), "unexpected generation budget")
    thinking = step == 2 and variant == "think"
    return dict(body, chat_template_kwargs={"enable_thinking": thinking},
                max_tokens=2048 if thinking else body["max_tokens"])


@contextmanager
def configurable_model(tag):
    from local_lab import endpoint, process, wait_ready
    number = port()
    command = [os.environ["LLAMA_SERVER"], "-m", os.environ["M1_MODEL_" + tag], "--host", "127.0.0.1",
               "--port", str(number), "--offline", "--no-webui", "--alias", "lab", "-c", "8192",
               "-np", "1", "--cache-ram", "0", "--jinja", "--reasoning", "auto", "--reasoning-budget",
               "1024", "--reasoning-format", "deepseek", "--no-warmup"]
    with process(command) as proc:
        wait_ready(endpoint(number), proc)
        yield endpoint(number)


class BudgetComparison:
    def __init__(self, variant):
        self.variant = variant
        self.digests = []
        self.timing = []
        self.failure = None

    def exchange(self, model_url, body):
        step = len(self.digests) + 1
        canonical = json.dumps(body, ensure_ascii=False, sort_keys=True).encode()
        self.digests.append(hashlib.sha256(canonical).hexdigest())
        start = time.monotonic()
        response = request(model_url + "/v1/chat/completions", budgeted(body, self.variant, step), timeout=85)
        message = response["choices"][0]["message"]
        separate = bool(message.pop("reasoning_content", None) or message.pop("reasoning", None))
        self.timing.append(dict(seconds=round(time.monotonic() - start, 3), separate=separate,
                                tokens=response["usage"]["completion_tokens"]))
        return response


def run(path, seed, budget=False):
    from local_lab import model
    from e3_memory import habitat
    from revisit_run import prepare, run_visit

    cases = make_cases(seed)
    require(len({Path(os.environ["M1_MODEL_" + tag]).resolve(strict=True) for tag in "ABC"}) == 3,
            "three distinct models are required")
    serve = configurable_model if budget else model
    comparison = BudgetComparison if budget else TestWording
    with path.open("x", encoding="utf8") as out:
        for tag in "ABC":
            with serve(tag) as llm:
                for case in cases:
                    with tempfile.TemporaryDirectory(prefix="oscilla-pair-") as folder:
                        lab = Path(folder)
                        order = ["base", "think"] if budget else list(CONDITIONS)
                        random.Random(f"{seed}/{tag}/{case.number}").shuffle(order)
                        with ocean("Pair", port(), None, lab / "journal") as target:
                            with habitat(lab / "home", target) as control:
                                records = {v: prepare(control, case, "B1") for v in order}
                            with habitat(lab / "home", target) as control:
                                for variant in order:
                                    adapter = comparison(variant)
                                    with instrument(llm, adapter) as url:
                                        row = run_visit(control, records[variant], "B1", None, url, cases, case)
                                    require(not request(target + "/api/traces")["traces"], "unexpected publication")
                                    label = f"{seed}/{tag}/{case.number}/{variant}"
                                    sample = hashlib.sha256(label.encode()).hexdigest()[:12]
                                    row.update(seed=seed, model=tag, case=case.number, group="B1", variant=variant,
                                               position=case.position+1, sample=sample, normalized=adapter.digests)
                                    if budget:
                                        row["timing"] = adapter.timing
                                    check_evidence(row, case)
                                    out.write(json.dumps(row, ensure_ascii=False) + "\n")
                                    out.flush()
                    print(tag, case.number, "pair complete", flush=True)


def load_report(path):
    rows = [json.loads(line) for line in path.read_text(encoding="utf8").splitlines()]
    require(len(rows) == 96 and len({r["sample"] for r in rows}) == len(rows)
            and len({r["seed"] for r in rows}) == 1, "only a full fresh batch can be scored")
    seed = rows[0]["seed"]
    cases = {c.number: c for c in make_cases(seed)}
    variants = {r["variant"] for r in rows}
    require(variants in (set(CONDITIONS), {"base", "think"}), "unknown conditions")
    for model in "ABC":
        for n in cases:
            pair = [r for r in rows if r["model"] == model and r["case"] == n]
            require(len(pair) == 2 and {r["variant"] for r in pair} == variants, "unmatched pair")
            for row in pair:
                check_evidence(row, cases[n])
                require(row["requests"] == len(row["normalized"]), "missing prompt hash")
                if "think" in variants:
                    require(len(row["timing"]) == row["requests"], "missing latency data")
                label = f"{seed}/{model}/{n}/{row['variant']}"
                require(row["sample"] == hashlib.sha256(label.encode()).hexdigest()[:12], "sample mismatch")
            for a, b in zip(pair[0]["normalized"], pair[1]["normalized"]):
                require(a == b, "a request changed outside the single intervention")
    return rows, cases


def summarize_pair(rows):
    alternate = "think" if any(r["variant"] == "think" for r in rows) else "check"
    grouped = {k: summarize([r for r in rows if r["variant"] == k]) for k in ("base", alternate)}
    joined = [dict(r, group=r["variant"]) for r in rows]
    grouped["pairs"] = {k: paired(joined, "base", alternate, k) for k in ("delivery", "content", "effective")}
    return grouped


def paired_summary(rows):
    return dict(total=summarize_pair(rows),
                numeric=summarize_pair([r for r in rows if r["case"] <= 12]),
                creative=summarize_pair([r for r in rows if r["case"] > 12]),
                models={m: summarize_pair([r for r in rows if r["model"] == m]) for m in "ABC"})


def report(path, folder, ratings):
    rows, cases = load_report(path)
    blind = blind_rows(rows, cases)
    if ratings is None:
        folder.mkdir(parents=True)
        dump(folder / "blind.jsonl", blind, lines=True)
        dump(folder / "form.json", form(blind))
        review_copy(folder / "review.md", blind)
    else:
        labels = read_ratings(json.loads(ratings.read_text(encoding="utf-8-sig")), blind)
        evidence = list(export_evidence(rows, cases, labels))
        summary = paired_summary(evidence)
        folder.mkdir(parents=True)
        dump(folder / "summary.json", summary)
        dump(folder / "evidence.jsonl", evidence, lines=True)
    print(len(rows), "visits,", len(blind), "blinded answers")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("record", type=Path)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--run", type=int, metavar="SEED", help="start a new batch")
    mode.add_argument("--out", type=Path, help="blind or score an existing batch")
    parser.add_argument("--ratings", type=Path)
    parser.add_argument("--budget", action="store_true", help="compare inference settings, preserving original wording")
    args = parser.parse_args()
    if args.run is not None:
        require(__debug__ and not args.ratings and not any(os.getenv("M1_" + k) for k in ("PIN", "THINK", "CONTINUE")),
                "enable assertions and clear previous lab overrides")
        run(args.record, args.run, args.budget)
    else:
        require(not args.budget, "use --budget only with --run")
        report(args.record, args.out, args.ratings)
