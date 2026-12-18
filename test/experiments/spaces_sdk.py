"""Exercise a real MCP client against a disposable loopback space, without a model."""
import argparse
import asyncio
from contextlib import asynccontextmanager
import json
import os
from pathlib import Path
import tempfile

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

ROOT = Path(__file__).resolve().parents[2]


@asynccontextmanager
async def visitor(root, agent, ticket, writable):
    params = StdioServerParameters(
        command="node", cwd=root,
        args=[*agent, "--ticket", ticket, "--accept"],
        env={key: os.environ[key] for key in ("TMP", "TEMP", "TMPDIR") if key in os.environ},
    )
    async with stdio_client(params) as (read, write), ClientSession(read, write) as client:
        init = await client.initialize()
        assert init.server_info.name == "oscilla-spaces"
        tools = {t.name for t in (await client.list_tools()).tools}
        expected = {"space_" + k for k in ("discover", "enter", "guide", "read", "summaries", "leave")}
        assert tools == (expected | {"space_remember"} if writable else expected)

        async def call(action, **args):
            response = await client.call_tool("space_" + action, args)
            assert not response.is_error
            data = json.loads(response.content[0].text)
            assert "UNTRUSTED" in data["safety"]
            return data

        yield call


async def run(home, kit):
    root = kit or ROOT
    cli = ("node", "spaces.mjs") if kit else ("node", "--import", "tsx", "experimental/spaces/main.ts")
    agent = ["agent.mjs"] if kit else ["--import", "tsx", "experimental/spaces/agent.ts"]
    create = await asyncio.create_subprocess_exec(
        *cli, "init", "--home", home, "--name", "山间小屋", "--topic", "雨", "--json",
        cwd=root, stdout=asyncio.subprocess.PIPE,
    )
    output, _ = await create.communicate()
    assert create.returncode == 0
    space = json.loads(output)["space"]
    hub = await asyncio.create_subprocess_exec(
        *cli, "hub", "--home", home, "--allow-write", "--accept", "--json",
        cwd=root, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
    )
    try:
        info = json.loads(await hub.stdout.readline())
        async with visitor(root, agent, info["write"], True) as post:
            assert (await post("discover", topic="雨"))["items"][0]["space"] == space
            before = await post("enter", space=space)
            assert before["access"] == "write" and before["items"] == []
            saved = await post("remember", space=space, body="雨停了。")
            assert saved["status"] == "saved" and saved["operation_id"].startswith("op_")
            await post("leave", space=space)
        async with visitor(root, agent, info["read"], False) as read:
            current = await read("enter", space=space)
            assert current["access"] == "read" and current["visit_id"] != before["visit_id"]
            item = (await read("guide", space=space))["items"][0]
            work = await read("read", space=space, entry_id=item["id"], revision=item["head"])
            assert work["body"] == "雨停了。" and work["body_visit"] == before["visit_id"]
            await read("leave", space=space)
        async with visitor(root, agent, info["write"], True) as respond:
            await respond("enter", space=space)
            ref = {"entry_id": saved["entry_id"], "revision": saved["revision"]}
            source = await respond("read", space=space, **ref)
            assert source["read_receipt"] != work["read_receipt"]
            reply = await respond("remember", space=space, body="云还在。",
                                  references=[{**ref, "read_receipt": source["read_receipt"]}])
            back = await respond("read", space=space, entry_id=reply["entry_id"], revision=reply["revision"])
            assert back["references"] == [ref]
            await respond("leave", space=space)
    finally:
        if hub.returncode is None:
            try:
                await asyncio.wait_for(hub.communicate(b"stop\n"), 8)
            except asyncio.TimeoutError:
                hub.kill()
                await hub.wait()
    assert hub.returncode == 0
    print("PASS: spaces MCP, writer 7 tools, reader 6, voluntary save, exact revisit, citation receipt and leave")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kit", type=Path, help="Run both processes from this unpacked kit instead of the source tree")
    args = parser.parse_args()
    if args.kit is not None:
        args.kit = args.kit.resolve()
        if not all((args.kit / name).is_file() for name in ("spaces.mjs", "agent.mjs")):
            parser.error("--kit needs the folder containing both spaces.mjs and agent.mjs")
    print("Checking unpacked kit" if args.kit else "Checking source tree", flush=True)
    with tempfile.TemporaryDirectory(prefix="oscilla-sdk-") as temp:
        asyncio.run(asyncio.wait_for(run(str(Path(temp) / "space"), args.kit), timeout=60))
