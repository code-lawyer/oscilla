"""Helpers for opt-in experiments. All model and product endpoints are loopback only."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import socket
import subprocess
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
BASE = Path(__file__).resolve().parent
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def endpoint(number):
    return "http://127.0.0.1:" + str(int(number))


def request(url, body=None, headers=None, timeout=20):
    assert url.startswith("http://127.0.0.1:")
    data = None if body is None else json.dumps(body, ensure_ascii=False).encode()
    params = {"Content-Type": "application/json", **(headers or {})}
    req = urllib.request.Request(url, data=data, headers=params)
    with HTTP.open(req, timeout=timeout) as response:
        return json.load(response)


@contextmanager
def process(command, *, env=None, log=None, stdout=None):
    inherited = {k: v for k, v in os.environ.items() if not k.startswith("HABITAT_SUMMARY_")}
    proc = subprocess.Popen(command, cwd=ROOT, encoding="utf-8", env={**inherited, **(env or {})},
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                            stdin=subprocess.DEVNULL, stdout=stdout or log or subprocess.DEVNULL,
                            stderr=log or subprocess.DEVNULL)
    try:
        yield proc
    finally:
        if proc.poll() is None:
            proc.terminate()
        try:
            proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


def wait_ready(url, proc):
    for _ in range(320):
        if proc.poll() is not None:
            raise RuntimeError("test service stopped unexpectedly")
        try:
            request(url + "/health", timeout=1)
            return
        except OSError:
            time.sleep(.25)
    raise TimeoutError("test service not ready")


@contextmanager
def model(tag):
    server = str(Path(os.environ["LLAMA_SERVER"]).resolve(strict=True))
    weights = str(Path(os.environ["M1_MODEL_" + tag]).resolve(strict=True))
    number = port()
    mode = ["--reasoning", "off"]
    if os.getenv("M1_THINK") == tag:
        mode = ["--reasoning", "on", "--reasoning-budget", "832", "--reasoning-format", "deepseek"]
    with process([server, "-m", weights, "--host", "127.0.0.1", "--port", str(number),
                  "--offline", "--no-webui", "--alias", "lab", "-c", "8192", "-np", "1",
                  "--cache-ram", "0", "--jinja", *mode, "--no-warmup"]) as proc:
        url = endpoint(number)
        wait_ready(url, proc)
        yield url


@contextmanager
def ocean(label, number, peer, journal):
    with process(["node", str(BASE / "ocean.mjs"), label, str(number), str(peer or "-"), str(journal)]) as proc:
        url = endpoint(number)
        wait_ready(url, proc)
        assert request(url + "/api/traces")["count"] == 0
        yield url


def lines(path):
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()] if path.exists() else []
