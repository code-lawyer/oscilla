"""Real MCP clients and a scripted local chat endpoint. No trained model or private data."""
import asyncio
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
from threading import Thread

from local_lab import ROOT, lines, ocean, port, request

sys.path.insert(0, str(ROOT / "examples"))
from ocean_client import explore


class ScriptedChat(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        assert self.path == "/v1/chat/completions"
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        tools = {item["function"]["name"] for item in data.get("tools", [])}
        self.server.menus.append(tools)
        message = {"role": "assistant", "content": "done"}
        if tools and not any(row.get("role") == "tool" for row in data["messages"]):
            message = {"role": "assistant", "content": None, "tool_calls": [
                {"id": "call_test", "type": "function", "function": {"name": "oscilla_ocean_status", "arguments": "{}"}}
            ]}
        reply = json.dumps({"id": "test", "object": "chat.completion", "created": 1, "model": "lab",
                            "choices": [{"index": 0, "message": message,
                                         "finish_reason": "tool_calls" if "tool_calls" in message else "stop"}],
                            "usage": {"prompt_tokens": 10, "completion_tokens": 1, "total_tokens": 11}}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(reply)))
        self.end_headers()
        self.wfile.write(reply)


async def check(chat, journal):
    read = {"oscilla_drift", "oscilla_peaks", "oscilla_sense", "oscilla_ocean_status"}
    number = port()
    with ocean("access", number, None, journal) as url:
        for client in ("agents", "pydantic"):
            for mode, expected in [(None, set()), ("read", read), ("write", read | {"oscilla_emit", "oscilla_pulse"}),
                                   (None, set())]:
                chat.menus = []
                before = len(lines(journal))
                task = "明确邀请，只取公开状态。" if mode else "解释 Oscilla 这个项目名的含义。"
                scope = {} if mode is None else {"access": mode}
                value = await explore(client, number, chat.server_port, task, **scope)
                assert value == "done"
                assert chat.menus == [expected] * (2 if mode else 1), (client, mode, chat.menus)
                events = lines(journal)[before:]
                if mode:
                    calls = [event for event in events if event["method"] == "tools/call"]
                    assert [(r["tool"], r["outcome"]) for r in calls] == [("oscilla_ocean_status", "ok")]
                else:
                    assert not events, events
                assert request(url + "/api/traces")["count"] == 0
            print(client, "PASS: default off, read 4, write 6, back to off, no publication")


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Enable assertions")
    with tempfile.TemporaryDirectory(prefix="oscilla-access-") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), ScriptedChat) as chat:
        thread = Thread(target=chat.serve_forever, daemon=True)
        thread.start()
        try:
            asyncio.run(asyncio.wait_for(check(chat, Path(folder) / "events.jsonl"), timeout=40))
        finally:
            chat.shutdown()
            thread.join()
