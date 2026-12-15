"""Apply an independent review to retained, de-identified evidence. No model logs required."""
import argparse
import json
from pathlib import Path

from revisit_compare import summarize_pair
from revisit_report import (LEFT, TASKS, aggregate, apply_rating, check_matrix, delivered, dump,
                            measure, read_ratings, require)


def replace_ratings(evidence, blind, sheet):
    expected = sorted((dict(sample=r["sample"], question=r["question"], answer=r["answer"]) for r in evidence
                       if r["group"] in TASKS and delivered(r) and r["answer"].strip() not in LEFT),
                      key=lambda item: item["sample"])
    require(expected == blind, "evidence and review set disagree")
    marks = read_ratings(sheet, blind)
    fresh = []
    for r in evidence:
        new = dict(r)
        apply_rating(new, marks)
        new["effective"] = measure(new, "effective") if r["group"] in TASKS else None
        fresh.append(new)
    return fresh


def rescore(folder, ratings, output):
    def read(name):
        return [json.loads(line) for line in (folder / name).read_text(encoding="utf8").splitlines()]

    sheet = json.loads(ratings.read_text(encoding="utf-8-sig"))
    rows = replace_ratings(read("results/evidence.jsonl"), read("review/blind.jsonl"), sheet)
    require(len({r["sample"] for r in rows}) == len(rows) and len({r["seed"] for r in rows}) == 1,
            "duplicate samples or mixed batches")
    if any("variant" in r for r in rows):
        require(len(rows) == 96 and {r["model"] for r in rows} == set("ABC")
                and {r["case"] for r in rows} == set(range(1, 17))
                and {r["variant"] for r in rows} in ({"base", "check"}, {"base", "think"}),
                "expected 48 complete pairs")
        summary = dict(total=summarize_pair(rows),
                       numeric=summarize_pair([r for r in rows if r["case"] <= 12]),
                       creative=summarize_pair([r for r in rows if r["case"] > 12]),
                       models={m: summarize_pair([r for r in rows if r["model"] == m]) for m in "ABC"})
    else:
        check_matrix([dict(r, pilot=False) for r in rows])
        summary = aggregate(rows)
    output.mkdir(parents=True)
    dump(output / "summary.json", summary)
    dump(output / "evidence.jsonl", rows, lines=True)
    print(len(rows), "visits,", len(sheet["ratings"]), "reviews applied")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path, help="one retained batch, with review/ and results/")
    parser.add_argument("--ratings", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True, help="a new local directory")
    args = parser.parse_args()
    rescore(args.folder, args.ratings, args.out)
