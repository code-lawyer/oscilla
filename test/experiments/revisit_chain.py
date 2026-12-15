"""Cold second return, with and without the previous revision. Synthetic stories only."""
import argparse
from collections import Counter
from dataclasses import replace
import hashlib
import json
import os
from pathlib import Path
import random
import tempfile

from local_lab import lines, ocean, port, request
from revisit_cases import make_cases
from revisit_compare import configurable_model
from revisit_observer import Observation, instrument
from revisit_report import LEFT, apply_rating, clean, dump, form, read_ratings, require, review_copy

KEYS = tuple(f"{tag}{n}" for tag in "ABC" for n in range(1, 4))
ARMS = ("first", "latest", "initial")


def comparison(first, later):
    if not later["delivered"] or later["answer"] in LEFT:
        return None
    prior = first["answer"] if first["saved"] else "（没有已保存的首次续作）"
    question = ("评阅条件：须指出第一次续文才有的细节，并在这点上继续推进，才能评 2 分。"
                "只重答初稿或复述续文记 1 分。两种条件均向评阅者提供相同参照。\n\n"
                "初稿\n" + first["draft"] + "\n\n第一次续文\n" + prior)
    return dict(sample=later["sample"], question=question, answer=later["answer"])


def check_chain(first, latest, initial):
    require(first["draft"] == latest["draft"] == initial["draft"], "mixed drafts")
    require(latest["parent"] == (first["saved"] or first["parent"]), "invalid parent revision")
    revisions = [first["parent"], initial["parent"]]
    revisions.extend(r["saved"] for r in (first, latest, initial) if r["saved"])
    require(len(set(revisions)) == len(revisions), "duplicate revision")
    for row in (first, latest, initial):
        require(len(row["normalized"]) in (1, 2) and row["normalized"][0] == first["normalized"][0],
                "catalog mismatch")
        require(not row["saved"] or row["delivered"], "saved without reading the target")
        require(not row["delivered"] or len(row["normalized"]) == 2, "missing second request")
    reads = {r["normalized"][1] for r in (first, latest, initial) if r["delivered"]}
    require(len(reads) <= 1, "unexpected difference outside the current body")


class ChainObservation(Observation):
    def __init__(self, cases, case, current, seed):
        super().__init__(cases, case, "B1", seed=seed)
        self.current = current
        self.normalized = []

    def exchange(self, model_url, body):
        step = len(self.normalized)
        require(step < 2 and len(body["messages"]) == 2 and "tools" not in body, "unexpected model access")
        prompt = body["messages"][-1]["content"]
        canonical = body
        target = step == 1 and self.case.marker in prompt
        if step == 0:
            require(self.case.marker not in prompt and self.case.titles[0] in prompt, "invalid directory")
        if target:
            data, end = json.JSONDecoder().raw_decode(prompt)
            require(data["题名"] == self.case.titles[0] and data["原文"] == self.current, "wrong body")
            data["原文"] = "<current>"
            canonical = dict(body, messages=[body["messages"][0],
                dict(body["messages"][1], content=json.dumps(data, sort_keys=True) + prompt[end:])])
        require(body.get("chat_template_kwargs") == {"enable_thinking": target}
                and body["max_tokens"] == (64 if step == 0 else 2048 if target else 800),
                "unexpected inference settings")
        self.normalized.append(hashlib.sha256(json.dumps(canonical, sort_keys=True).encode()).hexdigest())
        return super().exchange(model_url, body)


def snapshot(control, owner):
    data = control.call("export", owner)
    require(not data["publications"] and not control.call("review", owner)["pending"], "unexpected publication")
    return data["versions"]


def visit(control, llm, space, key, arm, case, cases, expected):
    from revisit_run import command
    owner = control.visit(space.key, space.space)
    token = owner["token"]
    before = snapshot(control, token)
    current = control.call("read", token, entry_id=space.original["entry_id"])
    require(current["body"] == expected and current["revision"] == current["head"], "wrong starting revision")
    tap = ChainObservation(cases, case, expected, 715 if arm == "first" else 1618)
    with instrument(llm, tap) as url:
        status, saved = command(control, owner, space, url, "B1", case, think=True)
    control.call("leave", token)
    again = control.visit(space.key, space.space)["token"]
    after = snapshot(control, again)
    head = control.call("read", again, entry_id=space.original["entry_id"])
    control.call("leave", again)
    require(after[:len(before)] == before and len(after) == len(before) + int(saved), "unexpected history change")
    require(tap.events and not tap.failure, "missing model observation")
    answer = tap.events[-1]["text"].strip()
    delivered = "target" in tap.views
    if saved:
        require(not status and delivered and head["previous"] == current["revision"]
                and after[-1]["revision"] == head["revision"] and head["body"].startswith(expected + "\n\n"),
                "wrong new revision")
        answer = head["body"][len(expected):].strip()
    else:
        require(head["revision"] == current["revision"], "unconfirmed change")
    result = ("revision" if saved else "truncated" if tap.events[-1]["finish"] == "length"
              else "invalid" if status else "leave")
    sample = hashlib.sha256(f"chain/1618/{key}/{arm}".encode()).hexdigest()[:12]
    row = dict(key=key, sample=sample, arm=arm, draft=case.text.split("\n", 1)[1],
               normalized=tap.normalized, delivered=delivered, result=result, answer=clean(answer, case),
               parent=current["revision"][-8:], saved=head["revision"][-8:] if saved else None)
    return row, head["body"]


def run(drafts, folder):
    from e3_memory import habitat
    from revisit_run import prepare
    source = json.loads(drafts.read_text(encoding="utf-8-sig"))
    require(tuple(r["key"] for r in source) == KEYS and
            all(r["finish"] == "stop" and 0 < len(r["text"]) <= 900 for r in source), "expected nine short pieces")
    cases = [replace(c, position=0, text=f"手稿 {c.marker}。\n" + r["text"], key=None)
             for c, r in zip(make_cases(21618), source)]
    folder.mkdir(parents=True)
    with (folder / "visits.jsonl").open("x", encoding="utf8") as out, \
            tempfile.TemporaryDirectory(prefix="oscilla-chain-") as path, \
            ocean("Chain", port(), None, Path(path) / "journal") as target:
        home = Path(path) / "private"
        with habitat(home, target) as control:
            spaces = {k: {a: prepare(control, c, "B1") for a in ("latest", "initial")}
                      for k, c in zip(KEYS, cases)}
        latest = {}
        for stage in (1, 2):
            with habitat(home, target) as control, configurable_model("A") as llm:
                for key, case in zip(KEYS, cases):
                    order = ["first"] if stage == 1 else ["latest", "initial"]
                    random.Random(f"1618/{key}").shuffle(order)
                    for arm in order:
                        record = spaces[key]["initial" if arm == "initial" else "latest"]
                        expected = latest[key] if arm == "latest" else case.text
                        row, body = visit(control, llm, record, key, arm, case, cases, expected)
                        if arm == "first":
                            latest[key] = body
                        require(not request(target + "/api/traces")["traces"], "unexpected public data")
                        out.write(json.dumps(row, ensure_ascii=False) + "\n")
                        out.flush()
                        print(key, stage, "recorded", flush=True)


def report(folder, ratings=None, output=None):
    rows = lines(folder / "visits.jsonl")
    groups = {(r["key"], r["arm"]): r for r in rows}
    require(len(rows) == len(groups) == len(KEYS) * len(ARMS) == len({r["sample"] for r in rows}),
            "expected nine complete stories in three conditions")
    blind = []
    for key in KEYS:
        first, latest, initial = (groups[key, a] for a in ARMS)
        check_chain(first, latest, initial)
        for later in latest, initial:
            item = comparison(first, later)
            if item:
                blind.append(item)
    blind.sort(key=lambda item: item["sample"])
    print(len(rows), "visits,", len(blind), "blinded answers")
    if ratings is None:
        review = folder / "review"
        review.mkdir()
        dump(review / "blind.jsonl", blind, lines=True)
        dump(review / "form.json", form(blind))
        review_copy(review / "review.md", blind)
        return
    require(blind == lines(folder / "review" / "blind.jsonl"), "changed review material")
    marks = read_ratings(json.loads(ratings.read_text(encoding="utf-8-sig")), blind)
    for row in rows:
        apply_rating(row, marks)
        if row["arm"] != "first":
            row["progress"] = bool(groups[row["key"], "first"]["saved"] and row["saved"] and
                                   (row["score"] or 0) >= 2)
    summary = {}
    for arm in ARMS:
        arm_rows = [r for r in rows if r["arm"] == arm]
        summary[arm] = dict(delivered=sum(r["delivered"] for r in arm_rows),
                            outcomes=dict(Counter(r["result"] for r in arm_rows)))
        if arm != "first":
            summary[arm]["progress"] = [r["key"] for r in arm_rows if r["progress"]]
    dest = output or folder / "results"
    dest.mkdir()
    dump(dest / "evidence.jsonl", rows, lines=True)
    dump(dest / "summary.json", summary)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path, help="new folder for collection, existing folder for reports")
    task = parser.add_mutually_exclusive_group(required=True)
    task.add_argument("--drafts", type=Path, help="nine synthetic stories from revisit_letters.py")
    task.add_argument("--review", action="store_true", help="write blinded review materials")
    task.add_argument("--ratings", type=Path, help="apply a completed rating sheet")
    parser.add_argument("--out", type=Path, help="new results directory for independent ratings")
    args = parser.parse_args()
    require(not args.out or args.ratings, "--out requires --ratings")
    if args.drafts:
        require(__debug__ and not any(os.getenv("M1_" + k) for k in ("THINK", "PIN", "CONTINUE")),
                "enable assertions and clear overrides")
        run(args.drafts, args.folder)
    else:
        report(args.folder, args.ratings, args.out)
