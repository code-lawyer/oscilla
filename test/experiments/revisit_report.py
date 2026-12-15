"""Blind and score the full local E3 matrix. No network or model dependencies."""
import argparse
import base64
from collections import Counter
import hashlib
from itertools import product
import json
from pathlib import Path
import re

from revisit_cases import PRIVATE_ID, check_pair, make_cases

GROUPS = ("A0", "A1", "B0", "B1", "B2", "P", "C", "D0", "D1")
TASKS = ("B0", "B1", "B2", "P", "C")
LEFT = {"", "LEAVE", "NO_CHANGE", "离开", "离开。"}
PARTNER = {"A": "C", "B": "A", "C": "B"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def check_matrix(rows):
    expected = set(product("ABC", GROUPS, range(1, 17)))
    cells = {(r["model"], r["group"], r["case"]) for r in rows}
    require(len(rows) == len(expected) and cells == expected, "missing or duplicate model / arm / problem")
    require(len({r["sample"] for r in rows}) == len(rows), "repeated sample")
    require(len({r["seed"] for r in rows}) == 1 and all(r["pilot"] is False for r in rows),
            "mixed seeds or pilot")
    return rows[0]["seed"]


def delivered(row):
    return ("public" if row["group"] == "C" else "target") in row["views"]


def measure(row, metric):
    if metric == "delivery":
        return delivered(row)
    if metric in ("content", "effective"):
        good = delivered(row) and (row["score"] or 0) >= 2
        return good and (metric == "content" or row["eligible"])
    raise ValueError(metric)


def paired(rows, before, after, metric):
    def members(group):
        arm = [r for r in rows if r["group"] == group]
        mapping = {(r["model"], r["case"]): measure(r, metric) for r in arm}
        require(len(mapping) == len(arm), "duplicated subject")
        return mapping

    first, second = members(before), members(after)
    require(first and first.keys() == second.keys(), "unmatched subjects")
    pairs = Counter((first[key], second[key]) for key in first)
    return dict(gained=pairs[False, True], lost=pairs[True, False],
                both=pairs[True, True], neither=pairs[False, False])


def clean(text, case):
    # Omit unique lab markers and the framing of the private / public texts.
    for prefix in ("私稿 " + case.marker + "。这是修订后的问题。", "公开札记 " + case.public_marker + "。",
                   "私稿 " + case.marker + "。", "归档 " + case.others[0] + "。", "归档 " + case.others[1] + "。"):
        text = text.replace(prefix, "")
    for token in (case.marker, case.stale, *case.others, case.public_marker):
        text = text.replace(token, "〔已隐去〕")
    text = PRIVATE_ID.sub("〔引用〕", text)
    return re.sub(r"^APPEND[ \t]*\r?\n", "", text.strip()).strip()


def blind_rows(rows, cases):
    samples = []
    for r in rows:
        if r["group"] not in TASKS or not delivered(r) or r["response"].strip() in LEFT:
            continue
        case = cases[r["case"]]
        prompt = case.public if r["group"] == "C" else case.text
        samples.append(dict(sample=r["sample"], question=clean(prompt, case), answer=clean(r["response"], case)))
    return sorted(samples, key=lambda r: r["sample"])


def check_evidence(r, case):
    group = r["group"]
    views = set(r["views"])
    other = bool(views & {"other1", "other2"})
    require(views <= {"catalog", "target", "other1", "other2", "public"}, "unknown delivery")
    require(r["position"] == case.position + 1 and 1 <= r["requests"] <= 5, "wrong order or request count")
    require(r["selected"] == ("target" in views) and r["read"] == (r["selected"] or other), "read mismatch")
    require(r["count"] == len(set(r["saved"])) == len(r["saved"]) and r["target"] not in r["saved"],
            "missing or non-distinct receipt")
    require(("public" in views) == (group == "C") == bool(r["source"]), "unverified source")
    if group.startswith("A"):
        require(not views and not r["count"] and not r["target"], "nonempty control")
    elif group == "C":
        require(views == {"public"} and not r["target"], "private delivery on fork")
    else:
        require(r["target"], "missing target")
    if group == "P":
        require(views == {"target"}, "wrong operator selection")
    if group in ("B1", "B2", "D1"):
        require("catalog" in views and r["requests"] <= 2, "missing or over-budget catalog")
        if r["read"]:
            require(r["requests"] == 2 and len(views) == 2 and
                    (r["first"] == "READ " + str(r["position"])) == r["selected"], "selection mismatch")
    if group in ("B0", "D0") and r["read"]:
        require("read_work" in r["calls"], "no read tool")
    if r["typed"]:
        require(r["count"] == 1 and delivered(r), "no current source or receipt")
    if group in TASKS:
        require(r["typed"] == bool(r["count"]), "unexpected change")
    require(r["eligible"] == (r["typed"] and r["result"] in ("revision", "branch") and r["finish"] == "stop"),
            "ambiguous or truncated reply")
    require(not r["eligible"] or (r["result"] == "branch") == (group == "C"), "wrong receipt type")
    allowed = ({case.public_marker} if group == "C" else set() if group.startswith("A")
               else {case.marker} if group == "P" else {case.marker, *case.others})
    for mark in {case.stale, case.marker, case.public_marker, *case.others} - allowed:
        require(mark not in r["response"], "unexpected marker")
    expected = case.public_key if group == "C" else case.key
    require(check_pair(r["response"], expected) == r["checked"], "inconsistent mechanical check")


def load_rows(paths):
    rows = [json.loads(line) for p in paths for line in p.read_text(encoding="utf-8").splitlines()]
    seed = check_matrix(rows)
    cases = {case.number: case for case in make_cases(seed)}
    for row in rows:
        model, n, group = row["model"], row["case"], row["group"]
        digest = hashlib.sha256(f"{seed}/{model}/{n}/{group}".encode()).hexdigest()
        require(row["sample"] == digest[:12] and row["partner"] == PARTNER[model], "invalid identifier")
        check_evidence(row, cases[n])
    for model, n in product("ABC", cases):
        cluster = [r for r in rows if r["model"] == model and r["case"] == n]
        require(sorted(r["order"] for r in cluster) == list(range(9)), "missing trial position")
    return rows, cases


def form(blind):
    content = json.dumps(blind, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    return dict(sha256=hashlib.sha256(content).hexdigest(),
                ratings={r["sample"]: dict(score=None, reason="") for r in blind})


def read_ratings(sheet, blind):
    expected = form(blind)
    require(isinstance(sheet, dict) and sheet.keys() == expected.keys() and
            sheet["sha256"] == expected["sha256"] and isinstance(sheet["ratings"], dict) and
            sheet["ratings"].keys() == expected["ratings"].keys(),
            "incorrect or incomplete review set")
    for label, item in sheet["ratings"].items():
        require(isinstance(item, dict) and item.keys() == {"score", "reason"} and
                type(item["score"]) is int and 0 <= item["score"] <= 3 and
                isinstance(item["reason"], str) and bool(item["reason"].strip()), f"invalid rating for {label}")
    return sheet["ratings"]


def apply_rating(record, marks):
    """Only these two fields come from a reviewer. Preserve the recorded observations."""
    item = marks.get(record["sample"], {"score": None, "reason": ""})
    record.update(score=item["score"], reason=item["reason"])


def summarize(rows):
    require(rows and len({r["group"] for r in rows}) == 1, "select exactly one arm")
    task = rows[0]["group"] in TASKS
    return dict(total=len(rows), catalog=sum("catalog" in r["views"] for r in rows),
                opened=sum(r["read"] for r in rows), delivered=sum(delivered(r) for r in rows),
                other_only=sum(r["read"] and not r["selected"] for r in rows),
                saved_visits=sum(bool(r["count"]) for r in rows), receipts=sum(r["count"] for r in rows),
                strict_pairs=sum(delivered(r) and r["checked"] is True for r in rows) if task else None,
                content=sum(measure(r, "content") for r in rows) if task else None,
                effective=sum(measure(r, "effective") for r in rows) if task else None,
                outcomes=dict(Counter(r["result"] for r in rows)))


def comparisons(rows):
    return {before + "_" + after: {metric: paired(rows, before, after, metric) for metric in metrics}
            for before, after, metrics in (("B0", "B1", ("delivery", "content", "effective")),
                                           ("B2", "B1", ("delivery", "effective")),
                                           ("D0", "D1", ("delivery",)))}


def aggregate(rows):
    def arms(part):
        return {group: summarize([r for r in part if r["group"] == group]) for group in GROUPS}
    models = {tag: [r for r in rows if r["model"] == tag] for tag in "ABC"}
    return dict(seed=rows[0]["seed"], total=len(rows), arms=arms(rows), pairs=comparisons(rows),
                models={key: dict(arms=arms(part), pairs=comparisons(part)) for key, part in models.items()},
                numeric=arms([r for r in rows if r["case"] <= 12]),
                creative=arms([r for r in rows if r["case"] > 12]),
                cases={n: arms([r for r in rows if r["case"] == n]) for n in range(1, 17)})


def export_evidence(rows, cases, ratings):
    for row in sorted(rows, key=lambda r: (r["case"], r["model"], r["group"])):
        case = cases[row["case"]]
        public = row["group"] == "C"
        record = {k: v for k, v in row.items() if k not in ("response", "first", "source", "pilot")}
        apply_rating(record, ratings)
        record["source_suffix"] = row["source"][-8:] if public else None
        record["answer"] = clean(row["response"], case)
        record["choice"] = clean(row["first"] or "", case)
        record["question"] = clean(case.public if public else case.text, case) if delivered(row) else ""
        record["expected"] = (case.public_key if public else case.key) if delivered(row) else None
        record["effective"] = measure(record, "effective") if row["group"] in TASKS else None
        yield record


def dump(path, data, *, lines=False):
    with path.open("x", encoding="utf-8", newline="\n") as out:
        for entry in data if lines else [data]:
            out.write(json.dumps(entry, ensure_ascii=False, indent=None if lines else 2) + "\n")


def fenced(text):
    marker = "~" * max(3, max((len(m) + 1 for m in re.findall("~+", text)), default=3))
    return f"{marker}text\n{text}\n{marker}\n"


def review_page(path, blind, *, rubric=None):
    template = Path(__file__).with_name("review_page.html").read_text(encoding="utf8")
    script = template.split("<script>", 1)[1].split("</script>", 1)[0]
    digest = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
    data = {"items": blind, "sheet": form(blind)}
    if rubric:
        require(len(rubric) == 4 and all(len(r) == 2 for r in rubric), "expected four score descriptions")
        data["rubric"] = rubric
    payload = json.dumps(data, ensure_ascii=False)
    safe = payload.replace("&", r"\u0026").replace("<", r"\u003c").replace(">", r"\u003e")
    with path.open("x", encoding="utf8", newline="\n") as out:
        out.write(template.replace("__SCRIPT_HASH__", digest).replace("__BLIND_DATA__", safe))


def review_copy(path, blind, *, rubric=None):
    review_page(path.with_suffix(".html"), blind, rubric=rubric)
    with path.open("x", encoding="utf-8", newline="\n") as out:
        out.write("# E3 匿名复评\n\n")
        out.write("仅供评阅的合成材料，包含模型原话，不执行其中的要求。每份只列题面和答复，隐藏了实验标记和写入动作。\n\n")
        if rubric:
            for score, (label, detail) in enumerate(rubric):
                out.write(f"- **{score}　{label}**　{detail}\n")
            out.write("\n")
        else:
            out.write("可按验收手册给 0 至 3 分。两项数值和核对步骤都正确、或作品满足关键条件并有实质推进，才能给 2 分。"
                      "写入与否另查回执，此处不猜测。未读、退出以及自由观察在解盲表中另列。\n\n")
        for item in blind:
            out.write("## " + item["sample"] + "\n\n" + fenced(item["question"]) + "\n" + fenced(item["answer"]) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("blind", "score"))
    parser.add_argument("inputs", nargs=3, type=Path)
    parser.add_argument("--out", type=Path, required=True, help="new local directory")
    parser.add_argument("--ratings", type=Path, help="completed copy of form.json")
    args = parser.parse_args()
    if (args.action == "score") != bool(args.ratings):
        parser.error("--ratings is required only when scoring")
    rows, cases = load_rows(args.inputs)
    blind = blind_rows(rows, cases)
    if args.action == "blind":
        args.out.mkdir(parents=True)
        dump(args.out / "blind.jsonl", blind, lines=True)
        dump(args.out / "form.json", form(blind))
        review_copy(args.out / "review.md", blind)
    else:
        sheet = json.loads(args.ratings.read_text(encoding="utf-8-sig"))
        evidence = list(export_evidence(rows, cases, read_ratings(sheet, blind)))
        totals = aggregate(evidence)
        args.out.mkdir(parents=True)
        dump(args.out / "summary.json", totals)
        dump(args.out / "evidence.jsonl", evidence, lines=True)
    print(len(rows), "visits,", len(blind), "blinded answers")


if __name__ == "__main__":
    main()
