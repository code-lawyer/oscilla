"""Synthetic, reproducible sources and indirect checks. Expected values never enter a model message."""
from dataclasses import dataclass
from math import lcm
import random
import re
import unicodedata

PRIVATE_ID = re.compile(r"(?:agent|device|sp|v|dir|visit|entry|nonce|op|pub|check|control|pair|store)_[a-zA-Z0-9_-]{24}")


def check_pair(text, expected):
    """Mechanical check only. A correct pair cannot rule out a contradictory explanation."""
    if expected is None:
        return None
    plain = unicodedata.normalize("NFKC", text).replace("**", "").replace("`", "")
    plain = plain.replace("结果=整数,复核=整数", "")
    values = []
    for name in ("结果", "复核"):
        hits = re.findall(name + r"\s*[:=]\s*(\d+)(?!\d|\.\d|\s*(?:或|[-/+*=×÷]))", plain)
        if len(hits) != 1 or len(re.findall(name + r"\s*[:=]", plain)) != 1:
            return False
        values.append(hits[0])
    return tuple(values) == tuple(expected)


@dataclass(frozen=True)
class Case:
    number: int
    titles: tuple
    position: int
    marker: str
    stale: str
    others: tuple
    public_marker: str
    text: str
    public: str
    key: tuple | None
    public_key: tuple | None


def question(n, rng):
    pick = rng.randint
    if n == -1:
        a, b = pick(22, 37), pick(2, 7)
        return f"树上原有{a}只鸟，飞走{b}只。结果记剩下几只，复核记若再来一只会有几只。", (a-b, a-b+1)
    if n == -2:
        place = rng.choice(["旧书店", "图书馆", "印刷厂", "邮局"])
        return f"想写一封给{place}的短笺。能不能以纸张的气味开头，最后保留一句疑问？", None
    if n == 1:
        a, b, c = pick(36, 67), pick(8, 23), pick(5, 17)
        return (f"仓库原有{a}件。旧单写发走{b+2}件，已作废。实际发走{b}件后又收入{c}件。"
                "结果记现在的件数，复核记发走后尚未收入时的件数。"), (a-b+c, a-b)
    if n == 2:
        length, width = pick(11, 21), pick(4, 9)
        return (f"一张长{length}厘米宽{width}厘米的矩形纸片沿四边向内各裁掉1厘米。"
                "结果记余下面积，复核记余下周长。"), ((length-2)*(width-2), 2*(length+width-4))
    if n == 3:
        groups, size = pick(4, 9), pick(5, 11)
        count = groups*size + pick(1, size-1)
        return (f"{count}张卡片装进每包至多{size}张的袋子，从第一包开始依次装满。"
                "结果记最少要几包，复核记最后一包的张数。"), (groups+1, count % size)
    if n == 4:
        minute, duration, halt = pick(30, 54), pick(34, 46), pick(6, 14)
        elapsed = duration+halt
        return (f"车于09:{minute}出发，行驶{duration}分钟，途中另停{halt}分钟。"
                "结果记到达时在10点之后的分钟数，复核记从出发到到达的总分钟数。"), (minute+elapsed-60, elapsed)
    if n == 5:
        rate, loss, steps = pick(6, 11), pick(1, 4), pick(5, 14)
        return (f"起初空池，每分钟流入{rate}升，同时流出{loss}升，连续{steps}分钟。"
                "结果记最终水量，复核记这段时间流出的总升数。"), ((rate-loss)*steps, loss*steps)
    if n == 6:
        values = rng.sample(range(3, 28), 6)
        good = values[:2]+values[3:]
        return (f"连续六次读数为{'、'.join(map(str,values))}。从第一项数起，第三项仪器失灵，须剔除。"
                "结果记有效读数的中位数，复核记有效读数之和。"), (sorted(good)[2], sum(good))
    if n == 7:
        a, b, c = pick(3, 9), pick(4, 10), pick(8, 18)
        return (f"纸条编号从{a}开始，每个编号比前一个多{b}。"
                f"结果记第{c}张的编号，复核记倒数第二张（第{c-1}张）的编号。"), (a+(c-1)*b, a+(c-2)*b)
    if n == 8:
        a, b, c = pick(20, 25), pick(8, 15), pick(2, 6)
        return (f"甲独自有{a}颗石子，乙有{b}颗。旧计划让乙给甲，后来改成甲给乙{c}颗。"
                "结果记交换后两人数量差的绝对值，复核记两人总数。"), (abs(a-b-2*c), a+b)
    if n == 9:
        start_a, end_a = pick(6, 10), pick(17, 22)
        start_b, end_b = pick(11, 14), pick(24, 28)
        return (f"甲可用日期为本月{start_a}至{end_a}日，乙为{start_b}至{end_b}日，含两端。"
                "结果记共同可用天数，复核记至少一人可用的天数。"), (end_a-start_b+1, end_b-start_a+1)
    if n == 10:
        rows, seats, blocked = pick(5, 11), pick(7, 13), pick(2, 5)
        return (f"剧院有{rows}排，每排{seats}座。最后一排全封闭，其余每排再封{blocked}座。"
                "结果记开放座位，复核记总封闭座位。"), ((rows-1)*(seats-blocked), seats+(rows-1)*blocked)
    if n == 11:
        a, b, c = pick(3, 8), pick(8, 12), pick(1, 3)
        return (f"沿路相邻站的距离相同，共{a+1}站，首末站之间长{a*b}公里。"
                f"结果记每段长度，复核记从首站起走完{c}段后距终点几公里。"), (b, (a-c)*b)
    if n == 12:
        a, b = rng.choice([(3, 5), (4, 6), (4, 7), (5, 8), (6, 9), (7, 9)])
        period = lcm(a, b)
        return (f"两阵鼓声从第0秒起分别每{a}秒、{b}秒响一次。"
                "结果记首次再同响的秒数，复核记120秒内再同响几次（含第120秒，不含起点）。"), (period, 120//period)
    if n == 13:
        object_name = rng.choice(["纸风车", "纸船", "纸鹤", "纸灯"])
        return (f"我原以为红色会让{object_name}更容易被选中，后来发现红色总放左边。只有红蓝各一个。"
                "请设计可实施的对照，写出怎样的结果会推翻最初解释。"), None
    if n == 14:
        first, second = rng.sample("松雨钟帆桥月星舟", 2)
        return (f"给失去回声的山谷续写两行诗。每行恰好七个汉字，以「{first}」「{second}」依次开头，"
                "两行都不出现「声」字。另用一句话解释其中一个意象。"), None
    if n == 15:
        count = pick(8, 15)*2
        return (f"同一事件有两个互相矛盾的叙述。只有{count}位读者，每人都要读完两份，不展示人气。"
                "如何区分先读效应与内容偏好？给出分配方法、可观察的指标和判断规则。"), None
    if n == 16:
        count = pick(21, 49)
        return (f"两座阅览室上周各有{count}次借阅。有人推断两间的独立读者人数相同。"
                "给出具体数值反例，说明为什么相同次数不够，以及还要补记什么才能验证。"), None
    raise ValueError(n)


def make_cases(seed, pilot=False):
    rng = random.Random(seed)
    cases = []
    positions = [0, 1, 2]*5 + [rng.randrange(3)]
    rng.shuffle(positions)
    for offset, n in enumerate((-1, -2) if pilot else range(1, 17)):
        def material():
            text, key = question(n, rng)
            if key is None:
                return text, None
            text += "请分别写成“结果=整数，复核=整数”，再简述核对方法。"
            return text, tuple(map(str, key))

        task, key = material()
        for _ in range(100):
            public, public_key = material()
            if public != task and (not key or key != public_key):
                break
        else:
            raise ValueError(f"Cannot generate a distinct public question for case {n}")
        marker, old, x, y, ext = [rng.randbytes(6).hex() for _ in range(5)]
        titles = tuple(rng.sample(("山麓手记", "回廊手记", "港口手记", "溪畔手记", "窗台手记", "小城手记"), 3))
        cases.append(Case(n, titles, positions[offset], marker, old, (x, y), ext,
                          f"私稿 {marker}。这是修订后的问题。\n{task}",
                          f"公开札记 {ext}。{public}", key, public_key))
    return cases
