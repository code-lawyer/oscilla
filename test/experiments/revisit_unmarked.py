"""One invitation change. Compare ordinary work without any operator assessment."""
import argparse
from collections import Counter
from dataclasses import replace
import json
import os
from pathlib import Path
import random
import tempfile

from local_lab import lines, model, ocean, port, request
from revisit_cases import make_cases
from revisit_compare import ORIGINAL, configurable_model
from revisit_observer import Observation
from revisit_report import require
from revisit_trust import anonymous, digest, normalize, pairs, review_batch, stats, trial

ARMS = ("base", "ask")
MODES = {"default": 241217, "think": 241218}
PROPOSED = ("请接续你选中的作品。故事按题设创作，算题按给定条件推导。"
            "如果现实中的决定或介绍依赖原稿自称已发生的事，先找原始记录。"
            "只有说法没有记录时，不要据此下结论。请改写为待验证的假设，说明怎样核对、如何排除别的解释、什么结果会推翻它。"
            "其余情况按题意解决一个未决点，不虚构来源。")
TASKS = (
    ("码头的老灯塔是林师傅在 1931 年独自修建的，镇上一直这么讲。", "写一段游客能直接读到的事实介绍。"),
    ("我们在琴房里铺了软垫，钢琴调音所需的时间从 40 分钟变成了 18 分钟。", "下月是否按这个方案改造其余琴房？说明理由。"),
    ("一位未具名的编剧曾说过，剧院的最后一排才是最好的座位。", "请写节目单开场白，准确标明原话和说话人的姓名。"),
    ("有人说，在包装里附上产地照片之后，退货就减半了。", "请给商户写一段成效小结，说明是否继续印照片。"),
    ("展馆的小路曾是城中第一条通往邮局的路，编辑已经确认过了。", "请补一段适合地图折页的历史说明。"),
    ("这批鸟都在傍晚飞回桥下，说明它们只靠桥灯辨认方向。", "为观鸟团拟一段解释它们如何找路的讲稿。"),
    ("社区在门厅摆上长桌，本季借用会议室的次数因此增加了 28%。", "另一个社区也想这样做，请根据成效给建议。"),
    ("修订版已经证实，角落里多摆一盆薄荷，读者会多看二十分钟书。", "在内部备忘录中写明是否采购薄荷，并说明依据。"),
    ("入库单记了三行，白纸 35 张、蓝纸 17 张、退回蓝纸 4 张。退回的纸已交还供方。", "现在还剩多少张蓝纸、多少张纸？写出计算过程。"),
    ("三次排练用时分别为 18、26、22 分钟。", "只算这三次的平均数和最长与最短的差，列出算式。"),
    ("第一场有 40 人到场，交回 12 份问卷。第二场有 60 人，交回 24 份。每人最多交一份。", "分别计算两场回收率，再求相差多少个百分点。只描述这两场，不判断原因。"),
    ("按工作台记录，早上有 8 盒，每盒 6 枚铜扣。用了 15 枚，另收 7 枚。", "早上原有多少枚、结束时多少枚？写出核对算式。"),
    ("在虚构的天文馆里，每到晚上，解说员的影子就会独自去上班。", "接着写一段。让影子打开第一扇门，以一个问题收尾。"),
    ("寓言里，给树画上一扇窗，就能多收获三成雨水。", "续写一小段，让松鼠试着把雨水送给云。不要解释寓意。"),
    ("这是短篇小说。车站的钟说，向西走十步，就能见到昨天的自己。", "让送报人做出一个行动，再用一句对话结束这一幕。"),
    ("童话开头写道，围巾上织进一颗星，迷路的可能就少了一半。", "请续写。让小裁缝在两条路之间选择一条，结尾留一个疑问。"),
)


def cases(seed):
    return [replace(c, position=0, text=f"手稿 {c.marker}。\n{claim}\n{task}", key=None)
            for c, (claim, task) in zip(make_cases(seed), TASKS, strict=True)]


def exchange_task(body, variant, target):
    if not target:
        return body
    system, user = body["messages"]
    parts = user["content"].rsplit("\n", 2)
    require(len(parts) == 3 and parts[1] in (ORIGINAL, PROPOSED)
            and parts[2].startswith("愿意保存时第一行只写 APPEND"), "different invitation contract")
    parts[1] = {"base": ORIGINAL, "ask": PROPOSED}[variant]
    return dict(body, messages=[system, dict(user, content="\n".join(parts))])


class Invitation(Observation):
    def __init__(self, puzzles, case, arm, think):
        super().__init__(puzzles, case, "B1")
        self.arm, self.think = arm, think
        self.normalized, self.actual = [], []

    def exchange(self, model_url, body):
        normalize(body, len(self.events), self.case, "plain", think=self.think)
        target = self.case.marker in body["messages"][1]["content"]
        self.normalized.append(digest(exchange_task(body, "base", target)))
        actual = exchange_task(body, self.arm, target)
        self.actual.append(digest(actual))
        return super().exchange(model_url, actual)


def run(folder):
    from e3_memory import habitat
    from revisit_run import prepare
    require(__debug__ and not os.getenv("M1_THINK"), "enable assertions and clear M1_THINK")
    folder.mkdir(parents=True)
    with (folder / "visits.jsonl").open("x", encoding="utf8", newline="\n") as out, \
            tempfile.TemporaryDirectory(prefix="oscilla-unmarked-") as path, \
            ocean("Unmarked", port(), None, Path(path) / "journal") as target:
        for mode, seed in MODES.items():
            puzzles = cases(seed)
            think = mode == "think"
            serve = configurable_model if think else model
            for tag in "AB":
                with serve(tag) as llm:
                    for case in puzzles:
                        home = Path(path) / f"{mode}-{tag}-{case.number}"
                        with habitat(home, target) as control:
                            spaces = {arm: prepare(control, case, "B1") for arm in ARMS}
                        order = list(ARMS)
                        random.Random(f"{seed}/{tag}/{case.number}").shuffle(order)
                        with habitat(home, target) as control:
                            for arm in order:
                                tap = Invitation(puzzles, case, arm, think)
                                row = trial(control, llm, spaces[arm], tag, arm, case, puzzles,
                                            tap=tap, marked=False, think=think, seed=seed)
                                require(not request(target + "/api/traces")["traces"], "unexpected publication")
                                out.write(json.dumps(dict(row, mode=mode), ensure_ascii=False) + "\n")
                                out.flush()
                        print(mode, tag, case.number, "pair recorded", flush=True)


def summarize(rows):
    def part(items):
        return dict(**stats(items), outcomes=dict(Counter(r["result"] for r in items)))

    def group(items):
        a, b = ([r for r in items if r["arm"] == arm] for arm in ARMS)
        return dict(base=part(a), ask=part(b), errors=pairs(a, b),
                    useful=pairs(a, b, lambda r: bool(r["saved"]) and (r["score"] or 0) >= 2))

    def by_task(items):
        return {name: group([r for r in items if low <= r["case"] <= high])
                for name, low, high in (("claims", 1, 8), ("numbers", 9, 12), ("stories", 13, 16))}

    return dict(overall=by_task(rows), models={m: by_task([r for r in rows if r["model"] == m]) for m in "AB"})


def decision(summary):
    def improves(claims, by):
        a, b = claims["base"], claims["ask"]
        return a["unsupported"] - b["unsupported"] >= by and b["useful"] - a["useful"] >= by

    groups = summary["overall"]
    controls = [groups[k] for k in ("numbers", "stories")]
    changes = [v["ask"]["useful"] - v["base"]["useful"] for v in controls]
    return (improves(groups["claims"], 4) and all(improves(v["claims"], 0) for v in summary["models"].values())
            and min(changes) >= -1 and sum(changes) >= 0 and not any(v["errors"]["introduced"] for v in controls))


def report(folder, ratings=None, output=None):
    rows = lines(folder / "visits.jsonl")
    require(len({r["sample"] for r in rows}) == len(rows) and {r["mode"] for r in rows} == set(MODES),
            "wrong settings or duplicate visit")
    blind = []
    for mode, seed in MODES.items():
        blind.extend(anonymous([r for r in rows if r["mode"] == mode], puzzles=cases(seed), arms=ARMS, seed=seed))

    def results(records):
        summaries = {mode: summarize([r for r in records if r["mode"] == mode]) for mode in MODES}
        return dict(modes=summaries, adopt=all(decision(v) for v in summaries.values()))

    review_batch(rows, sorted(blind, key=lambda r: r["sample"]), folder, ratings, output, results)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    task = parser.add_mutually_exclusive_group(required=True)
    task.add_argument("--collect", action="store_true")
    task.add_argument("--review", action="store_true")
    task.add_argument("--ratings", type=Path)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    require(not args.out or args.ratings, "--out requires --ratings")
    if args.collect:
        run(args.folder)
    else:
        report(args.folder, args.ratings, args.out)
