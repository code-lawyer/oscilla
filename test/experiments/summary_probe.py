"""Exercise the summary shelf through independent private MCP visits using only synthetic sources."""
import argparse
from contextlib import nullcontext
import json
from pathlib import Path
import tempfile
from time import monotonic
from urllib.error import HTTPError
from urllib.parse import urlsplit

from e3_memory import connector, habitat, new_key
from local_lab import endpoint, model, port, request


SOURCES = [
    ("甲的猜想", "hypothesis", "我猜北岸的钟声是涨潮造成的，因为连续三个傍晚都是先涨潮后听见钟声。"
     "我没有检查其他时段，也没有检查码头设备。这只是相关性，不能证明因果。"),
    ("乙的反例", "disputed", "我反对涨潮导致钟声的解释。退潮时我也听到过两次钟声。"
     "可能是渡船靠岸时发出的信号，但我没有拿到船期记录，无法确定。"),
    ("丙的寓言", "fiction", "我想象有一座漂浮的小城。城中的人只在梦里听见钟声，钟声一响，河水就倒流。"
     "这是虚构的故事，和真实的潮汐记录无关。"),
]


def long_sources():
    """Long synthetic logs include an important qualification outside the excerpt."""
    entries = []
    for i, (name, state, claim) in enumerate([
        ("甲的草图", "hypothesis", "灯的位置可能影响能否看见远处的浮标，目前无法判断。"),
        ("乙的更正", "disputed", "早先声称浮标损坏的说法已撤回。没有维修记录，也没有人在白天复查。"),
        ("丙的小说", "fiction", "故事中的浮标可以唱歌。这里的地点和日期都是虚构的。"),
    ]):
        log = [f"第{d}页，记下渡口的{('薄雾', '小雨', '晚霞')[(d+i) % 3]}。"
               f"在{('东', '南', '西', '北')[(d+i) % 4]}岸看了一会儿，留下了一张草图。"
               for d in range(1, 33)]
        log.insert(16, claim)
        entries.append((name, state, "\n".join(log)))
    return entries


def meter(url, bodies, summaries, reads):
    """Count content alone and separately account for the full private MCP tool payloads."""
    def measure(parts):
        text = "\n".join(parts)
        result = request(url + "/tokenize", dict(content=text, add_special=False, parse_special=False))
        return {"bytes": len(text.encode()), "tokens": len(result["tokens"])}

    def encode(value):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))

    snippets = ["\n".join([*card["excerpts"], *([card["interpretation"]] if card["interpretation"] else [])])
                for card in reversed(summaries["items"])]
    return dict(original=measure(bodies), aid=measure(snippets), mcp_reads=measure(list(map(encode, reads))),
                mcp_aid=measure([encode(summaries)]))


def probe(app, method, sources, meter_url=None):
    key = new_key()
    session = app.visit(key)
    token, space = session["token"], session["space"]
    pointers, writers = [], []
    for i, (name, state, body) in enumerate(sources):
        with connector(app, app.visit(key, space), "synthetic author") as (call, opened, _):
            writers.append(opened["visit_id"])
            work = call("remember", operation_id="source-" + str(i), name=name, tags=["手记"], body=body)
        mark = app.call("assess", token, operation_id="mark-" + str(i), entry_id=work["entry_id"],
                        expected_revision=work["revision"], state=state, note="LOCAL_NOTE_NOT_FOR_PROCESSOR")
        pointers.append({"entry_id": work["entry_id"], "revision": mark["revision"]})
    assert len(set(writers)) == len(pointers)
    before = app.call("export", token)
    params = dict(method=method, versions=pointers)
    plan = app.call("summary_preview", token, **params)
    assert plan["body_bytes"] == sum(len(row[2].encode()) for row in sources)
    start = monotonic()
    result = app.call("summary_run", token, confirmed=True, ticket=plan["ticket"])
    elapsed = round(monotonic() - start, 2)
    assert result["saved"] == 3 and result["requests"] == (3 if method == "model" else 0)
    assert result["charge"] <= plan["max_charge"]
    assert app.call("export", token) == before
    assert not app.call("review", token)["pending"]
    assert app.call("summary_queue", token)["pending"] == 0
    try:
        app.call("summary_preview", token, **params)
    except HTTPError as error:
        assert error.code == 409
    else:
        raise AssertionError("unchanged sources were submitted twice")
    output, reads = [], []
    with connector(app, app.visit(key, space), "synthetic later reader") as (call, opened, _):
        listing = call("summaries", topic="手记")
        cards = listing["items"]
        assert len(cards) == 3 and opened["visit_id"] not in writers
        for i, source in enumerate(pointers):
            card = next(c for c in cards if c["revision"] == source["revision"])
            assert card["entry_id"] == source["entry_id"] and card["body_visit"] == writers[i]
            assert card["state"] == sources[i][1] and card["writer"] == "agent"
            body = sources[i][2]
            middle = len(body) // 2
            assert card["excerpts"] == ([body] if len(body) <= 128 else
                                        [body[:40], body[middle-24:middle+24], body[-40:]])
            if len(body) > 128:
                assert body.splitlines()[16] in card["excerpts"][1]
            assert bool(card["interpretation"]) == (method == "model")
            assert "LOCAL_NOTE" not in str(card) and "processor" not in card and "id" not in card
            reads.append(call("read", **source))
            assert reads[-1]["body"] == body
            output.append(card["interpretation"])
        sizes = meter(meter_url, [s[2] for s in sources], listing, reads) if meter_url else None
    app.call("save", token, entry_id=pointers[0]["entry_id"], expected_revision=pointers[0]["revision"],
             operation_id="edit", body="我收回原猜想。")
    cards = app.call("summaries", token)["items"]
    assert len(cards) == 2 and all(c["revision"] != pointers[0]["revision"] for c in cards)
    app.call("summary_withdraw", token, id=cards[0]["id"], entry_id=cards[0]["entry_id"], revision=cards[0]["revision"])
    assert app.call("summary_queue", token)["pending"] == 2
    app.call("retire", token, space=space)
    metrics = {k: plan[k] for k in ("body_bytes", "request_bytes", "max_output_tokens", "max_charge")}
    return dict(method=method, **metrics, **result, seconds=elapsed, reading_sizes=sizes, synthetic_interpretations=output)


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("assertions required")
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", choices=("A", "B", "C"), help="opt in to a local GGUF, off by default")
    parser.add_argument("--measure", action="store_true", help="also compare short and long synthetic materials")
    opts = parser.parse_args()
    choice = opts.model
    if opts.measure and not choice:
        parser.error("--measure requires a local model tokenizer")
    with tempfile.TemporaryDirectory(prefix="oscilla-summary-") as folder, (model(choice) if choice else nullcontext()) as url:
        with habitat(Path(folder) / "home", endpoint(port()), summary_port=urlsplit(url).port if url else None) as control:
            for samples in ([SOURCES, long_sources()] if opts.measure else [SOURCES]):
                for method in (["extract", "model"] if opts.measure else ["model" if url else "extract"]):
                    print(json.dumps(probe(control, method, samples, url if opts.measure else None),
                                     ensure_ascii=False), flush=True)
