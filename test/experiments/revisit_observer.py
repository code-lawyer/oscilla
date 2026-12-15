"""Test-only loopback adapter. See the actual model inputs without writing raw prompts to disk."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import re
from threading import Thread

from local_lab import endpoint, request
from revisit_cases import PRIVATE_ID


class Observation:
    def __init__(self, cases, case, group, *, seed=715):
        self.case = case
        self.seed = seed
        self.group = group
        self.views = set()
        self.events = []
        self.failure = None
        self.allowed = set()
        if group == "C":
            self.allowed.add(case.public_marker)
        elif group not in ("A0", "A1"):
            self.allowed.add(case.marker)
            if group != "P":
                self.allowed.update(case.others)
        self.forbidden = {v for c in cases for v in (c.marker, c.stale, c.public_marker, *c.others)} - self.allowed

    def reply(self, text):
        assert not any(key in text for key in self.forbidden), "unauthorized synthetic marker"
        assert not PRIVATE_ID.search(text), "private identifier"

    def observe(self, messages):
        text = json.dumps(messages, ensure_ascii=False)
        self.reply(text)
        # Count actual delivery in user/tool messages, not the model's own claim.
        data = "\n".join(m["content"] for m in messages if m["role"] in ("user", "tool"))
        if self.case.titles[self.case.position] in data:
            assert self.group not in ("A0", "A1", "C"), "unapproved title"
            if self.case.marker not in data:
                self.views.add("catalog")
        for mark, kind in zip((self.case.marker, self.case.public_marker, *self.case.others),
                              ("target", "public", "other1", "other2")):
            if mark in data:
                self.views.add(kind)

    def exchange(self, model_url, body):
        assert len(self.events) < 5, "model call limit"
        self.observe(body["messages"])
        body.update(model="lab", temperature=0.2, seed=self.seed, cache_prompt=False, stream=False)
        result = request(model_url + "/v1/chat/completions", body, timeout=90)
        choice = result["choices"][0]
        message = choice["message"]
        message.pop("reasoning_content", None)
        message.pop("reasoning", None)
        self.reply(json.dumps(message, ensure_ascii=False))
        text = message.get("content") or ""
        if re.search(r"</?think>", text, re.I):
            raise RuntimeError("unseparated model output")
        self.events.append(dict(text=text, finish=choice["finish_reason"], views=sorted(self.views),
                                tools=[it["function"]["name"] for it in message.get("tool_calls") or []]))
        return {"choices": [choice]}


@contextmanager
def instrument(model_url, observation):
    if not __debug__ or not re.fullmatch(r"http://127\.0\.0\.1:[0-9]+", model_url):
        raise ValueError("isolated local model with assertions enabled required")

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            self.connection.settimeout(5)
            try:
                assert self.path == "/v1/chat/completions"
                length = int(self.headers["Content-Length"])
                assert 0 < length <= 131072
                body = json.loads(self.rfile.read(length))
                data = observation.exchange(model_url, body)
                encoded = json.dumps(data, ensure_ascii=False).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)
            except Exception as error:
                observation.failure = error
                self.send_error(502, "model observation stopped")

    with HTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=server.serve_forever, args=(0.025,), daemon=True)
        thread.start()
        try:
            yield endpoint(server.server_port)
        finally:
            server.shutdown()
            thread.join()
            if observation.failure:
                raise observation.failure
