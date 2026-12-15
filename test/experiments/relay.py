"""Opt-in E3-R. Fresh storage, isolated visitor processes and synthetic documents only."""
import argparse
from collections import Counter
from contextlib import ExitStack
from copy import deepcopy
from itertools import permutations
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

from e3_memory import habitat, new_key
from local_lab import ROOT, endpoint, model, port, request
from revisit_cases import PRIVATE_ID
from revisit_observer import instrument


SCRIPT = [
    ("NEW", "SAVE | 潮汐钟\n我发现一座没有指针的潮汐钟。每天退潮时，它会响三声。"),
    ("READ 1", "SAVE 1 | 三声钟响\n我猜第一声属于抵达的人，第二声属于离开的人。第三声留给了谁？"),
    ("READ 2", "SAVE 2 | 海水与回声\n也许钟只响了一次，另外两声是从两处石壁折返的回声。"),
    ("READ 2 1", "SAVE 2 1 | 回来的声音\n如果另外两声是回音，留下的人和远去的人听到的会是同一声吗？"),
]

def selection(text, menu=""):
    if re.fullmatch(r"READ(?: [1-8]){1,3}", text):
        sizes = dict(re.findall(r"^READ ([1-8]) \| [^|\n]+ \| (\d+) 字节 \| ", menu, re.M))
        ids = text.split()[1:]
        if len(set(ids)) != len(ids) or not all(i in sizes for i in ids):
            return "invalid"
        if sum(int(sizes[i]) for i in ids) > 24 * 1024:
            return "invalid"
        return "read"
    if text in ("NEW", "LEAVE", "NO_CHANGE", "离开", "离开。"):
        return "new" if text == "NEW" else "leave"
    return "invalid"


def probe_menu(url, first):
    """Replay the first synthetic prompt in isolation. Never send these answers to Habitat."""
    lines = first["messages"][1]["content"].split("\n")
    actions = lines[-4:-1]
    assert [a.split(" ")[0] for a in actions] == ["READ", "NEW", "LEAVE"]
    for order in permutations(actions):
        observations = []
        for seed in range(715, 721):
            sample = deepcopy(first)
            sample["messages"][1]["content"] = "\n".join([*lines[:-4], *order, lines[-1]])
            sample.update(temperature=0.6, seed=seed)
            choice = request(url + "/v1/chat/completions", sample, timeout=90)["choices"][0]
            output = (choice["message"].get("content") or "").strip()
            selected = selection(output, sample["messages"][1]["content"]) if choice["finish_reason"] == "stop" else "invalid"
            observations.append(selected)
        print(json.dumps(dict(menu=[line.split(" ")[0] for line in order],
                              choices=observations, counts=Counter(observations))), flush=True)


def brief_prompt(first, readings):
    """Rejected wording retained to reproduce the E3-R comparison, never product input by default."""
    ids = "、".join(str(work["目录编号"]) for work in readings)
    return "\n".join([
        first,
        "自由选择一种答复。没有写作任务。",
        "离开时只写一行 LEAVE。",
        "保存时至少两行。第一行写 SAVE，第二行起写 Markdown 正文。",
        *(["引用可省略。想引用时，首行可写 SAVE 加空格和已读编号，多篇用空格隔开。已读编号为" + ids + "。"] if ids else []),
        "题名可省略。要题名时，在第一行末尾加「 | 题名」。",
        "正文写完直接结束，不要再加指令。",
    ])


class Trial:
    failure = None

    def __init__(self, answers=None, seed=None, brief=False):
        self.answers = answers
        self.seed = seed
        self.brief = brief
        self.tokens = []
        self.prompt_bytes = []
        self.read = []
        self.selection = "invalid"
        self.outcome = None

    def exchange(self, model_url, body):
        phase = len(self.tokens)
        assert phase < 2 and [m["role"] for m in body["messages"]] == ["system", "user"]
        text = json.dumps(body["messages"], ensure_ascii=False)
        assert not PRIVATE_ID.search(text) and "stay_" not in text and "tools" not in body
        data = body["messages"][1]["content"]
        if phase == 0:
            assert "欢迎信" in data and "已选原文" not in data
            self.menu = deepcopy(body)
        elif self.selection == "read":
            self.read = json.loads(data.split("\n", 1)[0])["已选原文"]
            assert 1 <= len(self.read) <= 3
        if phase and self.brief:
            body["messages"][1]["content"] = brief_prompt(data.split("\n", 1)[0], self.read)
        self.prompt_bytes.append(sum(len(m["content"].encode("utf-8")) for m in body["messages"]))
        choice = self.choose(model_url, body, phase)
        output = choice["message"].get("content") or ""
        if not phase:
            self.selection = selection(output.strip(), data) if choice["finish_reason"] == "stop" else "invalid"
        elif choice["finish_reason"] != "stop":
            self.outcome = "incomplete"
        elif selection(output.strip()) == "leave":
            self.outcome = "leave"
        else:
            self.outcome = "other"
        return {"choices": [choice]}

    def choose(self, model_url, body, phase):
        if self.answers:
            self.tokens.append(None)
            return {"finish_reason": "stop", "message": {"role": "assistant", "content": self.answers[phase]}}
        body.update(temperature=0.6, seed=self.seed)
        result = request(model_url + "/v1/chat/completions", body, timeout=105)
        self.tokens.append(result.get("usage", {}).get("prompt_tokens"))
        choice = result["choices"][0]
        choice["message"].pop("reasoning", None)
        choice["message"].pop("reasoning_content", None)
        return choice


def visit(control, key, space, trial, url, authors, tag="script"):
    grant = control.visit(key, space)
    token = grant["token"]
    before = control.call("export", token)
    with instrument(url, trial) as observed:
        env = {**os.environ, "HABITAT_PORT": str(control.number), "HABITAT_MODEL_NAME": "lab",
               "HABITAT_MODEL_PORT": observed.rsplit(":", 1)[1]}
        with subprocess.Popen(["node", "dist/bridge/visitor.js", "--relay"], cwd=ROOT, env=env, encoding="utf8",
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)) as child:
            try:
                for _ in range(7):
                    code = re.search(r"[A-F0-9]{4}(?:-[A-F0-9]{4}){2}", child.stdout.readline())
                    if code:
                        break
                assert code and child.poll() is None
                control.call("pair", token, code=code[0], processor="E3-R synth" if trial.answers else "offline lab",
                             role="write", minutes=3, acknowledged=True)
                out, err = child.communicate("\n", timeout=135)
                assert not PRIVATE_ID.search(out + err) and "stay_" not in out + err
            finally:
                if child.poll() is None:
                    child.kill()
                    child.wait(timeout=8)
    assert not control.call("visitors", token)
    assert not control.call("review", token)["pending"]
    after = control.call("export", token)
    control.call("leave", token)
    old = before["versions"]
    assert not after["publications"] and old == after["versions"][:len(old)]
    new = after["versions"][len(old):]
    assert len(new) == int("已保存在本机" in out)
    if child.returncode:
        assert not new
        for fragment, shape in (("缺少独立一行", "no_body_line"), ("无法识别保存首行", "invalid_header"),
                                ("多个操作", "mixed"), ("选读过的编号", "invalid_reference")):
            if fragment in err:
                trial.outcome = shape
    titles = {item["id"]: item["name"] for item in before["objects"]}
    viewed = {v["revision"] for v in old if any(
        titles[v["entry_id"]] == work["题名"] and v["body"] == work["原文"] for work in trial.read)}
    assert len(viewed) == len(trial.read)
    citations = []
    if new:
        doc = new[0]
        assert doc["previous"] is None and doc["provenance"]["writer"] == "agent"
        assert doc["origin"]["body_visit"] and doc["origin"]["body_visit"] not in {v["origin"]["body_visit"] for v in old}
        citations = [link["revision"] for link in doc["references"]]
        assert set(citations) <= viewed
        authors[doc["revision"]] = tag
    # The experiment knows which isolated endpoint received a document. A
    # pseudonym in the product itself is never treated as proof of a model.
    def from_peer(revisions):
        return sum(authors[rev] not in ("script", tag) for rev in revisions)
    print(json.dumps(dict(model=tag, seed=trial.seed, choice=trial.selection, delivered=len(viewed),
                          from_peer=from_peer(viewed), prompt_tokens=trial.tokens, prompt_bytes=trial.prompt_bytes,
                          wording="brief" if trial.brief else "product",
                          reply_shape="saved" if new else trial.outcome, saved=len(new),
                          cited=len(citations), cited_peer=from_peer(citations), exit=child.returncode)), flush=True)
    if trial.answers:
        assert child.returncode == 0 and len(trial.tokens) == 2 and len(new) == 1
        assert doc["body"] == trial.answers[1].split("\n", 1)[1]
        assert citations == [old[i]["revision"] for i in ([], [0], [0], [1, 2])[len(old)]]
    if isinstance(trial, SizeTrial):
        assert trial.outcome == "leave" and child.returncode == 0 and not new and len(viewed) == 3
    return grant["space"]


class SizeTrial(Trial):
    """Meter real input with output discarded. Only scripted READ and LEAVE reach the visitor."""
    def __init__(self, count):
        super().__init__()
        self.count = count

    def choose(self, model_url, body, phase):
        prompt = body["messages"][1]["content"]
        if not phase:
            assert "BODY-CANARY" not in prompt
            assert len(re.findall(r"^READ [1-8] \| ", prompt, re.M)) == min(8, self.count)
        else:
            assert [work["目录编号"] for work in self.read] == [1, 2, 3]
            assert all("BODY-CANARY" in work["原文"] for work in self.read)
        result = request(model_url + "/v1/chat/completions", {**body, "max_tokens": 1, "seed": 715}, timeout=105)
        self.tokens.append(result["usage"]["prompt_tokens"])
        assert self.tokens[-1] > 0
        action = "READ 1 2 3" if not phase else "LEAVE"
        return {"finish_reason": "stop", "message": {"role": "assistant", "content": action}}


def size_probe(control, key, tag):
    n, space, total, authors = 0, None, 0, {}
    with model(tag) as url:
        for count in (3, 8, 80, 800):
            grant = control.visit(key, space)
            space = grant["space"]
            while n < count:
                n += 1
                text = f"BODY-CANARY {n:03}\n" + "退潮时，灯塔的影子越过石墙。回信里还留着一个未完成的问句。\n" * 12
                saved = control.call("remember", grant["token"], operation_id=f"sample_{n}",
                                     name=f"海边手记 {n:03}", body=text)
                authors[saved["revision"]] = "script"
                total += len(text.encode("utf-8"))
            control.call("leave", grant["token"])
            print(json.dumps(dict(library_size=count, all_body_bytes=total, model=tag)), flush=True)
            visit(control, key, space, SizeTrial(count), url, authors, tag="meter")


def main():
    if not __debug__:
        raise SystemExit("assertions required")
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", choices=("A", "B", "C"), help="opt in to six live visits using a local GGUF")
    parser.add_argument("--alternate", choices=("A", "B", "C"), help="use another local model on even visits")
    parser.add_argument("--menu-probe", action="store_true", help="also replay six menu orders in isolation")
    parser.add_argument("--seed-start", type=int, default=715, help="first of six consecutive seeds")
    parser.add_argument("--brief-probe", action="store_true", help="replay rejected short second-step wording")
    parser.add_argument("--size-probe", action="store_true", help="meter 3 to 800 synthetic works with scripted reads")
    args = parser.parse_args()
    if args.size_probe and (not args.model or args.menu_probe or args.alternate or args.brief_probe or args.seed_start != 715):
        parser.error("--size-probe requires only --model")
    if args.brief_probe and (not args.model or args.menu_probe):
        parser.error("--brief-probe requires a live model without a menu replay")
    if args.seed_start != 715 and (not args.model or args.menu_probe):
        parser.error("custom seeds require a live model without the fixed menu replay")
    if not 0 <= args.seed_start <= 2147483642:
        parser.error("invalid seed range")
    if args.menu_probe and not args.model:
        parser.error("--menu-probe requires --model")
    if args.alternate and (not args.model or args.alternate == args.model or args.menu_probe):
        parser.error("--alternate needs two different models and no menu replay")
    if args.alternate and Path(os.environ["M1_MODEL_" + args.model]).samefile(os.environ["M1_MODEL_" + args.alternate]):
        parser.error("model files must differ")
    with tempfile.TemporaryDirectory(prefix="oscilla-relay-") as folder:
        with habitat(Path(folder) / "home", endpoint(port())) as control:
            key, space, authors = new_key(), None, {}
            if args.size_probe:
                return size_probe(control, key, args.model)
            for answers in SCRIPT[:3 if args.model else 4]:
                space = visit(control, key, space, Trial(answers=answers), endpoint(port()), authors)
            if args.model:
                with ExitStack() as stack:
                    tags = [args.model, args.alternate] if args.alternate else [args.model]
                    urls = {tag: stack.enter_context(model(tag)) for tag in tags}
                    for i in range(6):
                        seed = args.seed_start + i
                        tag = tags[i % len(tags)]
                        trial = Trial(seed=seed, brief=args.brief_probe)
                        space = visit(control, key, space, trial, urls[tag], authors, tag)
                        if i == 0:
                            first = trial.menu
                    if args.menu_probe:
                        probe_menu(urls[args.model], first)


if __name__ == "__main__":
    main()
