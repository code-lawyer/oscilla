"""Explicit, opt-in HTTPS pilot. Appends one non-sensitive synthetic work per room."""
import argparse
import asyncio
from contextlib import asynccontextmanager
import json
import os
from pathlib import Path
import secrets
import time

import httpx2
from online_sdk import check_site, visitor


def command(args, action):
    return ("node", "--import", "tsx", "experimental/online/main.ts", action, "--site", args.site,
            "--home", str(args.home), "--accept", "--json")


async def receive(process):
    while True:
        line = await asyncio.wait_for(process.stdout.readline(), 35)
        if not line:
            raise RuntimeError("Host stopped before expected event")
        data = json.loads(line)
        if data["state"] == "failed":
            raise RuntimeError(data["error"])
        if data["state"] != "interrupted":
            return data
        print("Temporary relay interruption", flush=True)


@asynccontextmanager
async def launch(args, writable):
    process = await asyncio.create_subprocess_exec(
        *command(args, "host"), *(["--allow-write"] if writable else []),
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
    )
    info = {}

    async def control(line):
        process.stdin.write((line + "\n").encode())
        await process.stdin.drain()
        result = await receive(process)
        assert result["state"] == "status"
        return result

    try:
        info = await receive(process)
        assert info["state"] == "online" and info["origin"] == args.site
        assert ("write" in info) == writable and len(info["spaces"]) == 2
        print("PASS signed host poll and private invitation creation", flush=True)
        yield info, control
    finally:
        if process.returncode is None:
            process.stdin.close()
            try:
                await asyncio.wait_for(process.wait(), 12)
            except asyncio.TimeoutError:
                process.kill()
                await process.wait()
                raise
        if "read" in info:
            assert process.returncode == 0 and not Path(info["read"]).parent.exists()
            print("PASS host closed and temporary invitations removed", flush=True)


async def pilot(args):
    started = time.monotonic()
    marker = secrets.token_hex(5)
    body = f"潮线 · 受邀测试 {marker}\n\n退潮时，一圈细沙留在石头边。"
    second = f"岩层 · 受邀测试 {marker}\n\n山路转弯时，能看到石头里细细的纹路。"
    async with launch(args, True) as (tickets, control):
        old = json.loads(Path(tickets["read"]).read_text("utf8"))["token"]
        async with visitor(args.site, tickets["write"]) as write, visitor(args.site, tickets["read"]) as read:
            a, b = ({"space": i["space"]} for i in tickets["spaces"])
            cards = (await read("discover"))["items"]
            assert {c["space"] for c in cards} == {a["space"], b["space"]} and not any(c["writable"] for c in cards)
            assert all(c["writable"] for c in (await write("discover"))["items"])
            await write("remember", expect="DENIED", **a, body="unvisited")
            visit = await write("enter", **a)
            assert visit["welcome"] and visit["access"] == "write"
            op = {"operation_id": "test_" + marker, "body": body, "name": "潮线 · " + marker, **a}
            saved = await write("remember", **op)
            assert saved["status"] == "saved" and saved["operation_id"] == op["operation_id"]
            reference = {"entry_id": saved["entry_id"], "revision": saved["revision"]}
            same = await write("remember", **op)
            assert all(same[k] == v for k, v in reference.items())
            await write("leave", **a)
            reading = await read("enter", **a)
            assert reading["access"] == "read" and reading["visit_id"] != visit["visit_id"]
            work = await read("read", **a, **reference)
            assert work["body"] == body and work["body_visit"] == visit["visit_id"]
            print("PASS two-phase save, idempotency, separate read-only visitor, body and origin", flush=True)
            added = await control("invite read")
            extra = next(g["file"] for g in added["guests"] if g["slot"] == "read-2")
            async with visitor(args.site, extra) as other:
                assert (await other("enter", **a))["visit_id"] != reading["visit_id"]
                assert (await other("read", **a, **reference))["body"] == body
                remaining = await control("revoke read-2")
                assert [g["slot"] for g in remaining["guests"]] == ["read-1", "write-1"]
                assert not Path(extra).exists() and Path(tickets["read"]).is_file()
                await other("read", **a, **reference, expect="DENIED")
                assert (await read("read", **a, **reference))["body"] == body
            print("PASS per-guest revocation, same-role visit and original reference retained", flush=True)
            await write("enter", **b)
            assert not any(x["id"] == reference["entry_id"] for x in (await write("guide", **b))["items"])
            saved_b = await write("remember", **b, body=second, name="岩层 · " + marker)
            ref_b = {"entry_id": saved_b["entry_id"], "revision": saved_b["revision"]}
            stopped = await control("off a")
            assert [s["online"] for s in stopped["spaces"]] == [False, True]
            await read("read", **a, **reference, expect="OFFLINE")
            assert [i["space"] for i in (await read("discover"))["items"]] == [b["space"]]
            assert (await write("read", **b, **ref_b))["body"] == second
            print("PASS stopped room A, independent directory and room B reads", flush=True)
            await control("on a")
            await read("read", **a, **reference, expect="DENIED")
            await read("enter", **a)
            revoked = await control("revoke write")
            assert revoked["roles"] == ["read"] and not Path(tickets["write"]).exists()
            await write("remember", **b, body="revoked", expect="DENIED")
            assert (await read("read", **a, **reference))["body"] == body
            await read("leave", **a)
            print("PASS re-entry required, revoked writer denied, reader unaffected", flush=True)

    process = await asyncio.create_subprocess_exec(*command(args, "summarize"), stdout=asyncio.subprocess.PIPE)
    output, _ = await asyncio.wait_for(process.communicate(), 35)
    assert process.returncode == 0
    assert all(s["summaries"]["saved"] >= 1 for s in json.loads(output)["spaces"])
    print("PASS local excerpts after shutdown", flush=True)
    async with launch(args, False) as (tickets, _):
        async with visitor(args.site, tickets["read"]) as read:
            for addr, ref, content in [(a, reference, body), (b, ref_b, second)]:
                assert (await read("enter", **addr))["access"] == "read"
                assert (await read("read", **addr, **ref))["body"] == content
                assert (await read("summaries", **addr))["items"]
                await read("leave", **addr)
        # A previous signed ticket can reach its old topic until expiry, never the new desk.
        async with httpx2.AsyncClient(trust_env=False, proxy=os.environ.get("OSCILLA_TEST_HTTPS_PROXY"),
                                     follow_redirects=False, timeout=30) as http:
            response = await http.post(args.site + "/api/mcp", headers={"Authorization": "Bearer " + old},
                json={"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                      "params": {"name": "space_discover", "arguments": {}}})
            if response.status_code != 401:
                assert response.status_code == 200
                assert json.loads(response.json()["result"]["content"][0]["text"])["error"] == "OFFLINE"
        print("PASS old ticket isolated, new read-only round, exact works and excerpts", flush=True)
    print("PASS live invited MCP pilot in", round(time.monotonic() - started, 1), "seconds", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", required=True, type=check_site)
    parser.add_argument("--home", required=True, type=Path)
    parser.add_argument("--accept", required=True, action="store_true")
    asyncio.run(pilot(parser.parse_args()))
