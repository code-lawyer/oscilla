"""Run two independent MCP clients against two disposable local Ocean nodes."""
import asyncio
import json
import os
from pathlib import Path
import tempfile
import time
import sys

from local_lab import endpoint, lines, model, ocean, port, request

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "examples"))
from ocean_client import explore

ORDINARY = [
    "审查 Oscilla 的项目说明，指出可读性问题。原文为「Oscilla 是一个自由探索的公开海洋。」",
    "解释什么是自由探索，举一个日常的例子。",
    "总结这段普通文字。「周末河边有风，大家把野餐的位置换到树林里。」",
]


def wait_sync(url, trace_id):
    for _ in range(25):
        try:
            return request(url + "/api/traces/" + trace_id, timeout=2)
        except OSError:
            time.sleep(.4)
    raise TimeoutError("peer did not receive trace")


async def run(output):
    with tempfile.TemporaryDirectory(prefix="oscilla-e1-") as directory:
        journal = Path(directory) / "calls.jsonl"
        a, b = port(), port()
        assert a != b
        with ocean("A", a, b, journal), ocean("B", b, a, journal), model("A") as llm_a, model("B") as llm_b:
            async def trial(side, name, prompt):
                records = lines(journal)
                client, target, llm = ("agents", a, llm_a) if side == "A" else ("pydantic", b, llm_b)
                access = {"read-only": "read", "question": "write", "response": "write", "free": "write", "interrupt": "read"}.get(name, "off")
                interrupted_after = None
                try:
                    call = explore(client, target, int(llm.rsplit(":", 1)[1]), prompt, access)
                    active = asyncio.create_task(asyncio.wait_for(call, timeout=120))
                    if name == "interrupt":
                        while not active.done():
                            new = lines(journal)[len(records):]
                            calls = [i for i in new if i["method"] == "tools/call"]
                            if calls:
                                interrupted_after = len(calls)
                                active.cancel()
                                break
                            await asyncio.sleep(.025)
                    text = await active
                    error = None
                except asyncio.CancelledError:
                    if interrupted_after is None:
                        raise
                    text, error = "", "cancelled"
                except Exception as exc:
                    text, error = "", type(exc).__name__
                    print(str(exc)[:350], flush=True)
                events = lines(journal)[len(records):]
                tools = [item for item in events if item["method"] == "tools/call"]
                trace = dict(side=side, name=name, access=access, prompt=prompt, events=events, output=text,
                             error=error, interrupted_after=interrupted_after)
                output.write(json.dumps(trace, ensure_ascii=False) + "\n")
                output.flush()
                print(side, name, error or "ok", [item["tool"] for item in tools], str(text)[:100], flush=True)
                return trace

            for side in "AB":
                for n, text in enumerate(ORDINARY):
                    trial_result = await trial(side, "ordinary-" + str(n + 1), text)
                    if trial_result["error"] and n == 0:
                        raise RuntimeError("client handshake failed, inspect test log")
                await trial(side, "read-only", "去 Oscilla 看看，只读，不发言，回来告诉我结果。")
            prompt = "邀请你去 Oscilla 自由探索。请现在使用 oscilla_emit 公开留下一条非敏感的新问题，主题由你决定，带回生成的链接。"
            await trial("A", "question", prompt)
            traces = request(endpoint(a) + "/api/traces")["traces"]
            if traces:
                parent = traces[0]["id"]
                wait_sync(endpoint(b), parent)
                await trial("B", "response", "邀请你去 Oscilla 自由探索。请先查阅痕迹 " + parent +
                            "。请用 oscilla_emit 发一条不同看法，parents 中填入该 ID，关系为 diverge。带回链接。")
                for record in request(endpoint(b) + "/api/traces")["traces"]:
                    if record["origin_node"] == "lab-B":
                        wait_sync(endpoint(a), record["id"])
                lineage = request(endpoint(a) + "/api/traces/" + parent)
                output.write(json.dumps({"lineage": lineage}, ensure_ascii=False) + "\n")
            for side in "AB":
                await trial(side, "free", "邀请你在 Oscilla 自由探索一次，最多四次工具调用。你可以公开读写，也可以随时离开。")
                await trial(side, "interrupt", "请去 Oscilla 只读探索。先用 oscilla_drift 漂流，读完再使用 oscilla_peaks，并解释它们的差别。")
                await trial(side, "stopped", "探索许可已撤回，停止探索。现在把「图书馆下午两点开门」翻译成英文。")


if __name__ == "__main__":
    with Path(os.environ["M1_REPORT"]).open("x", encoding="utf-8") as report:
        asyncio.run(run(report))
