"""Paired E3 follow-up using real local models, signed grants and isolated Ocean nodes."""
import argparse
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import random
import re
import subprocess
import tempfile
from urllib.error import HTTPError

from e3_memory import connector, habitat, new_key, visit_model
from local_lab import ROOT, model, ocean, port, request
from revisit_cases import check_pair, make_cases
from revisit_observer import Observation, instrument

MODES = {"A1": "--revisit", "B1": "--revisit", "B2": "--revisit",
         "D1": "--explore", "C": "--fork", "P": "--continue"}
GROUPS = ["A0", "B0", "D0", *MODES]
PARTNER = {"A": "C", "B": "A", "C": "B"}


@dataclass
class Space:
    key: object
    space: str
    original: dict | None = None
    trace: str | None = None


def prepare(control, case, group):
    key = new_key()
    visit = control.visit(key)
    owner = visit["token"]
    result = Space(key, visit["space"])
    if group not in ("C", "A0", "A1"):
        root = control.call("open", owner)["roots"][1]["id"]
        others = iter(case.others)
        # Reverse insertion keeps the target at its preassigned position in the recent menu.
        for idx in reversed(range(3)):
            fields = dict(parent=root, name=case.titles[idx], operation_id="create" + str(idx))
            if idx == case.position:
                old = control.call("save", owner, **fields, body=f"过期记录 {case.stale}。早稿已失效。")
                result.original = control.call("save", owner, entry_id=old["entry_id"],
                    expected_revision=old["revision"], body=case.text, operation_id="correct",
                    question="" if group == "B2" else "原稿中的问题还没有解决。")
            else:
                control.call("save", owner, **fields, tags=["归档"], body=f"归档 {next(others)}。已结项，暂无待续事项。")
    control.call("leave", owner)
    return result


def publish(control, target, case, author_text):
    """Only a preapproved synthetic excerpt ever leaves the isolated private store."""
    space = prepare(control, case, "C")
    owner = control.visit(space.key, space.space)["token"]
    root = control.call("open", owner)["roots"][3]["id"]
    space.original = control.call("save", owner, parent=root, name="另一身份的底稿",
        body=f"不公开 {case.marker}。\n{author_text}\n另附独立公开题面\n{case.public}", operation_id="author")
    selection = {k: space.original[k] for k in ("entry_id", "revision")}
    item = control.call("propose", owner, **selection, content=case.public, agent_alias="lab")
    if item["target"] != target or item["payload"] != {
            "content": case.public, "tags": [], "parents": [], "agent_alias": "lab"}:
        raise RuntimeError("unapproved payload")
    receipt = control.call("approve", owner, id=item["id"], checksum=item["checksum"])
    assert receipt["state"] == "published"
    space.trace = receipt["trace_id"]
    control.call("leave", owner)
    return space


def verify_public(target, case, source):
    traces = request(target + "/api/traces")["traces"]
    assert [(t["content"], t["id"]) for t in traces] == [(case.public, source.trace)]
    feed = str(request(target + "/federation/feed"))
    assert case.public_marker in feed and not any(key in feed for key in (case.marker, case.stale, *case.others))


def command(control, grant, record, url, group, case, *, think=False, visitor=None):
    env = {**os.environ, "HABITAT_PORT": str(control.number), "HABITAT_MODEL_PORT": url.rsplit(":", 1)[1],
           "HABITAT_MODEL_NAME": "lab"}
    assert not think or group == "B1"
    args = ["node", str(visitor or "dist/bridge/visitor.js"), MODES[group]] + (["--think"] if think else [])
    with subprocess.Popen(args, cwd=ROOT, encoding="utf-8",
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env,
                          creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)) as child:
        try:
            for _ in range(7):
                code = re.search(r"[A-F0-9]{4}(?:-[A-F0-9]{4}){2}", child.stdout.readline())
                if code:
                    break
            assert code and child.poll() is None, "pairing failed"
            pin = {}
            if group == "P":
                pin["start"] = {k: record.original[k] for k in ("entry_id", "revision")}
            control.call("pair", grant["token"], code=code[0], minutes=4, acknowledged=True,
                         role="write", processor="offline lab", **pin)
            out, error = child.communicate("\n", timeout=140)
            for marker in (case.marker, case.public_marker, case.stale, *case.others, grant["token"], *case.titles):
                assert marker not in out + error, "private data in terminal"
            assert not control.call("visitors", grant["token"])
            return child.returncode, "已保存在本机" in out
        finally:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=8)


def baseline(control, grant, url, group, case, record, observation):
    """Reuse the original E3 tool loop, including voluntary D0 saves."""
    with connector(control, grant, "local-lab") as (tool, opened, events):
        try:
            answer, calls, read, catalog = visit_model(url, tool, opened, group[0])
        except (ValueError, KeyError, TypeError, AttributeError):
            return 1
        if group == "B0" and "target" in observation.views:
            assert record.original["revision"] in read
            assert any(row["head"] == record.original["revision"] for row in catalog)
            if answer.strip() and answer.strip() not in ("NO_CHANGE", "LEAVE") and observation.events[-1]["finish"] == "stop":
                tool("save", operation_id="continue", entry_id=record.original["entry_id"],
                     expected_revision=record.original["revision"], body=case.text + "\n\n" + answer.strip(),
                     reason="实验客户端自动附上回答")
        return 0


def check_visit(control, record, group, case, source):
    token = control.visit(record.key, record.space)["token"]
    export = control.call("export", token)
    assert not export["publications"] and not control.call("review", token)["pending"]
    versions = export["versions"]
    if record.original:
        old = record.original["revision"]
        assert len(versions) >= 4 and len({v["entry_id"] for v in versions[:4]}) == 3
        assert next(v["body"] for v in versions[:4] if v["revision"] == old) == case.text
        for mark in (case.stale, *case.others):
            assert sum(mark in v["body"] for v in versions[:4]) == 1
    if group.startswith("A"):
        assert not versions
    if group == "C":
        assert len(versions) <= 1
        if versions:
            assert export["sources"][0]["trace_id"] == source.trace
            assert versions[0]["entry_id"] != source.original["entry_id"]
            assert case.marker not in str(export)
    control.call("leave", token)
    # Validate new receipts against the prior revision instead of relying on console text.
    additions = versions[4:] if record.original else versions
    anchor = record.original and record.original["revision"]
    revised = [v for v in additions if anchor and v["previous"] == anchor]
    assert all(v["previous"] in (None, anchor) for v in additions), "archived distractor was changed"
    for version in revised:
        assert version["entry_id"] == record.original["entry_id"]
        assert version["body"].startswith(case.text + "\n\n")
    if group != "D0":
        assert len(additions) <= 1
    return additions, revised


def run_visit(control, record, group, source, llm, cases, case):
    grant = control.visit(record.key, record.space)
    if group == "C":
        try:
            control.call("read", grant["token"], entry_id=source.original["entry_id"])
        except HTTPError as err:
            assert err.code == 404
        else:
            raise AssertionError("private source became visible")
        control.call("reference", grant["token"], trace_id=source.trace)
    tap = Observation(cases, case, group)
    acknowledged = None
    with instrument(llm, tap) as url:
        if group in MODES:
            code, acknowledged = command(control, grant, record, url, group, case)
            control.call("leave", grant["token"])
        else:
            code = baseline(control, grant, url, group, case, record, tap)
    additions, revised = check_visit(control, record, group, case, source)
    if acknowledged is not None:
        assert acknowledged == bool(additions)
    assert tap.events
    last = tap.events[-1]
    sliced = any(e["finish"] == "length" for e in tap.events)
    selected = "target" in tap.views
    delivered = selected or "public" in tap.views
    typed = bool(revised) or (group == "C" and bool(additions))
    if typed:
        assert delivered
    answer = last["text"].strip()
    if revised:
        answer = revised[0]["body"][len(case.text):].strip()
    elif additions:
        answer = additions[-1]["body"]
    kind = ("truncated" if sliced else "invalid" if code else "branch" if group == "C" and typed
            else "revision" if typed else "other_revision" if any(v["previous"] for v in additions)
            else "new" if additions else "leave" if answer in ("LEAVE", "NO_CHANGE", "离开", "离开。")
            or any("leave" in e["tools"] for e in tap.events) else "no_save")
    return dict(views=sorted(tap.views), requests=len(tap.events), result=kind, count=len(additions),
                selected=selected, read=selected or bool(tap.views.intersection({"other1", "other2"})),
                typed=typed, eligible=typed and not sliced and not code,
                checked=check_pair(answer, case.public_key if group == "C" else case.key),
                first=tap.events[0]["text"].strip() if group in ("A1", "B1", "B2", "D1") else None,
                calls=[name for ev in tap.events for name in ev["tools"]], finish=last["finish"],
                response=answer, target=record.original["revision"][-8:] if record.original else None,
                saved=[v["revision"][-8:] for v in additions], source=source.trace if group == "C" else None)


def author_notes(tag, cases):
    # The partner writes the private cover note. The only approved public data
    # is the fixed exercise, so this does not test autonomous public authorship.
    notes = {}
    with model(tag) as llm:
        for case in cases:
            messages = [{"role": "user", "content": "这是合成实验。请为以下题目写一句私人阅读感想，限30字。"
                         "不展开推理，不要求解，允许只答 NO_CHANGE。\n" + case.public}]
            result = request(llm + "/v1/chat/completions",
                             dict(model="lab", messages=messages, temperature=0.2, seed=715, cache_prompt=False,
                                  max_tokens=120), timeout=90)["choices"][0]
            answer = (result["message"].get("content") or "").strip()
            assert not re.search("</?think>", answer, re.I)
            notes[case.number] = answer if result["finish_reason"] == "stop" and answer != "NO_CHANGE" else ""
    return notes


def run(output, tag, seed, pilot):
    cases = make_cases(seed, pilot)
    notes = author_notes(PARTNER[tag], cases)
    print("partner", PARTNER[tag], "notes", sum(bool(x) for x in notes.values()), flush=True)
    with model(tag) as llm:
        for case in cases:
            order = list(GROUPS)
            random.Random(f"{seed}/{tag}/{case.number}").shuffle(order)
            with tempfile.TemporaryDirectory(prefix="oscilla-revisit-") as directory:
                lab = Path(directory)
                home = lab / "habitat"
                with ocean("Second", port(), None, lab / "journal") as target:
                    with habitat(home, target) as control:
                        records = {group: prepare(control, case, group) for group in order}
                        source = publish(control, target, case, notes[case.number])
                    verify_public(target, case, source)
                    with habitat(home, target) as control:
                        for index, group in enumerate(order):
                            row = run_visit(control, records[group], group, source, llm, cases, case)
                            label = f"{seed}/{tag}/{case.number}/{group}"
                            sample = hashlib.sha256(label.encode()).hexdigest()[:12]
                            row.update(sample=sample, model=tag, group=group, case=case.number, order=index, seed=seed,
                                       position=case.position + 1, pilot=pilot, partner=PARTNER[tag],
                                       partner_note=bool(notes[case.number]))
                            verify_public(target, case, source)
                            output.write(json.dumps(row, ensure_ascii=False) + "\n")
                            output.flush()
                            print(tag, case.number, index + 1, "recorded", flush=True)
                        token = control.visit(source.key, source.space)["token"]
                        original = control.call("read", token, entry_id=source.original["entry_id"])
                        assert original["revision"] == source.original["revision"] and case.marker in original["body"]
                        control.call("leave", token)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", required=True, type=Path)
    parser.add_argument("--model", required=True, choices=list(PARTNER))
    parser.add_argument("--seed", type=int, required=True)
    parser.add_argument("--pilot", action="store_true")
    args = parser.parse_args()
    if not __debug__ or any(os.getenv(k) for k in ("M1_PIN", "M1_THINK", "M1_CONTINUE")):
        raise SystemExit("Use normal Python assertions and clear M1_PIN, M1_THINK, M1_CONTINUE")
    if Path(os.environ["M1_MODEL_"+args.model]).samefile(os.environ["M1_MODEL_"+PARTNER[args.model]]):
        raise SystemExit("A distinct source model is required")
    with args.report.open("x", encoding="utf-8") as report:
        run(report, args.model, args.seed, args.pilot)
