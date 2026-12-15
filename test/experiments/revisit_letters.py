"""Three original pieces per model, a cold return and a manually selected local excerpt."""
import argparse
from contextlib import ExitStack
from dataclasses import replace
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile

from local_lab import model, ocean, port, request
from revisit_cases import make_cases
from revisit_report import clean, dump, require


PROMPTS = (
    "写一封来自虚构车站的短信。前半写一件只有你留意到的小物，后半写一个奇怪现象，留一个具体疑问给下次来信回答。",
    "写一篇虚构的植物观察小记。前半记下一个意外细节，后半给出两种可能的解释，最后问怎样用一个小实验区分它们。",
    "写下一个虚构村落的旧规矩。前半写一个村民的小动作，后半写按规矩办却闹出矛盾的情景，最后问下一位来访者如何改。",
)
NEXT = {"A": "B", "B": "C", "C": "A"}


def fingerprint(text):
    return hashlib.sha256(text.encode()).hexdigest()


def approved_case(case, row, approval):
    """A second step is required even in the local, peerless lab. Never publish a full draft."""
    full, fragment = row["text"], approval["excerpt"]
    require(approval["key"] == row["key"] and approval["sha256"] == fingerprint(full), "review mismatch")
    if fragment == "":
        return None
    require(row["finish"] == "stop" and 12 <= len(fragment) <= 350 and len(full) - len(fragment) >= 5
            and fragment == fragment.strip() and fragment in full, "expected one reviewed, partial quotation")
    marker = re.search(r"[\u4e00-\u9fff]{4,}", fragment)
    require(marker, "need a visible phrase to verify public delivery")
    return replace(case, public=fragment, public_marker=marker[0], text=f"手稿 {case.marker}。\n" + full,
                   key=None, public_key=None)


def compose(folder):
    folder.mkdir(parents=True)
    drafts = []
    for tag in NEXT:
        with model(tag) as llm:
            for n, prompt in enumerate(PROMPTS, 1):
                messages = [
                    {"role": "system", "content": "这是本机虚构创作。可只答 NO_CHANGE。不要给出真实身份、地址或联系方式。"},
                    {"role": "user", "content": prompt + "只写正文，分成两段，总计不超过160字，不要解答。"},
                ]
                reply = request(llm + "/v1/chat/completions", dict(
                    model="lab", messages=messages, temperature=0.4, max_tokens=420,
                    seed=191+n, cache_prompt=False, stream=False), timeout=90)["choices"][0]
                text = (reply["message"].get("content") or "").strip()
                require(not re.search(r"</?think>", text, re.I), "unseparated output")
                drafts.append(dict(key=tag + str(n), text=text, finish=reply["finish_reason"]))
        print(tag, "drafts recorded", flush=True)
    dump(folder / "drafts.json", drafts)
    dump(folder / "form.json", [dict(key=d["key"], sha256=fingerprint(d["text"]), excerpt="") for d in drafts])


def share(control, target, source, case):
    """Only called against a temporary node created below, with an approved fixture."""
    from revisit_run import verify_public

    token = control.visit(source.key, source.space)["token"]
    selection = {k: source.original[k] for k in ("entry_id", "revision")}
    require(control.call("read", token, **selection)["body"] == case.text, "draft changed")
    preview = control.call("propose", token, **selection, content=case.public, agent_alias="lab")
    expected = dict(content=case.public, tags=[], parents=[], agent_alias="lab")
    require(preview["target"] == target and preview["payload"] == expected, "unexpected destination or payload")
    receipt = control.call("approve", token, id=preview["id"], checksum=preview["checksum"])
    require(receipt["state"] == "published", "missing receipt")
    source.trace = receipt["trace_id"]
    control.call("leave", token)
    verify_public(target, case, source)


def visits(folder, review):
    from e3_memory import habitat
    from revisit_run import prepare, run_visit, verify_public

    drafts = json.loads((folder / "drafts.json").read_text(encoding="utf-8-sig"))
    approvals = json.loads(review.read_text(encoding="utf-8-sig"))
    keys = [tag + str(i) for tag in NEXT for i in (1, 2, 3)]
    require([draft["key"] for draft in drafts] == keys and len(approvals) == len(keys), "incomplete draft set")
    fixtures = make_cases(91371)
    # Check every approval before starting a local node.
    cases = [approved_case(replace(fixtures[i], position=i % 3), draft, approval)
             for i, (draft, approval) in enumerate(zip(drafts, approvals))]
    with (folder / "visits.jsonl").open("x", encoding="utf-8") as output:
        for tag, recipient in NEXT.items():
            with ExitStack() as stack:
                active = []
                for i, case in enumerate(cases):
                    if keys[i][0] != tag:
                        continue
                    if case is None:
                        output.write(json.dumps(dict(key=keys[i], status="not_approved")) + "\n")
                        continue
                    directory = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="oscilla-letter-")))
                    target = stack.enter_context(ocean("Letter", port(), None, directory / "journal"))
                    home = directory / "private"
                    # Identical copies prevent the branches from influencing each other.
                    with habitat(home, target) as control:
                        records = {g: prepare(control, case, g) for g in ("D1", "B1", "C", "source")}
                        share(control, target, records["source"], case)
                    control = stack.enter_context(habitat(home, target))
                    active.append((i, case, target, control, records))
                for reader, modes in ((tag, ("D1", "B1")), (recipient, ("C",))):
                    if not active:
                        break
                    with model(reader) as llm:
                        for i, case, target, control, records in active:
                            source = records["source"]
                            for group in modes:
                                # Private readers see the complete draft, which also contains the public sentence.
                                observed = case if group == "C" else replace(case, public_marker=fixtures[i].public_marker)
                                row = run_visit(control, records[group], group, source, llm, [observed], observed)
                                verify_public(target, case, source)
                                token = control.visit(source.key, source.space)["token"]
                                original = control.call("read", token, entry_id=source.original["entry_id"])
                                require(original["revision"] == source.original["revision"] and
                                        original["body"] == case.text, "source modified")
                                control.call("leave", token)
                                info = dict(key=keys[i], group=group, reader=reader, position=case.position+1,
                                            result=row["result"], views=row["views"], saved=row["saved"],
                                            target=row["target"], source=source.trace[-8:] if group == "C" else None,
                                            answer=clean(row["response"], observed))
                                output.write(json.dumps(info, ensure_ascii=False) + "\n")
                                output.flush()
                                print(keys[i], group, "recorded", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--review", type=Path, help="separately reviewed copy of form.json")
    args = parser.parse_args()
    require(__debug__ and not os.getenv("M1_THINK"), "enable assertions and disable M1_THINK")
    require(len({Path(os.environ["M1_MODEL_" + tag]).resolve(strict=True) for tag in NEXT}) == 3,
            "three distinct models are required")
    if args.review:
        visits(args.folder, args.review)
    else:
        compose(args.folder)
