"""An optional smoke test with the real Python MCP client and a throwaway space."""
import asyncio
import json
from pathlib import Path
import tempfile
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from e3_memory import habitat, new_key
from local_lab import ROOT, port, endpoint


async def exercise(number, control=None, role="read"):
    params = StdioServerParameters(command="node", args=["dist/bridge/agent.js"],
                                   cwd=ROOT, env={"HABITAT_PORT": str(number)})
    async with stdio_client(params) as (read, write), ClientSession(read, write) as client:
        init = await client.initialize()
        tools = await client.list_tools()
        names = {tool.name for tool in tools.tools}
        assert len(names) == 17 and {"habitat_recent", "habitat_suggest", "habitat_guide", "habitat_remember",
                                     "habitat_backlinks", "habitat_summaries"} <= names and "habitat_assess" not in names
        assert not any(name.startswith("habitat_summary_") for name in names)
        assert all(name.startswith("habitat_") for name in names)
        print("MCP", init.protocol_version, init.server_info.version, len(names), "tools", flush=True)

        async def call(action, error=False, **data):
            output = await client.call_tool("habitat_" + action, data)
            assert bool(output.is_error) == error
            return json.loads(output.content[0].text)

        if not control:
            assert "OFFLINE" in str(await call("open", True))
            return
        token = control.visit(new_key())["token"]
        root = control.call("open", token)["roots"][0]["id"]
        receipt = control.call("save", token, name="归来", body="SYNTHETIC_TEXT", question="下一段呢？",
                               parent=root, operation_id="sample")
        waiting = await call("open")
        assert waiting["status"] == "waiting"
        control.call("pair", token, code=waiting["code"], role=role, minutes=2,
                     processor="MCP test", acknowledged=True)
        assert (await call("open"))["role"] == role
        shelf = await call("recent")
        assert shelf["view"] == "metadata_only" and "habitat_read" in shelf["notice"]
        assert "SYNTHETIC_TEXT" not in str(shelf) and "下一段呢？" not in str(shelf)
        assert shelf["items"] == [{"id": receipt["entry_id"], "head": receipt["revision"],
                                   "name": "归来", "has_question": True}]
        item = shelf["items"][0]
        source = dict(entry_id=item["id"], revision=item["head"])
        memory = dict(operation_id="remember", body="# 合成材料", references=[source])
        assert (await call("guide"))["items"][0]["id"] == item["id"]
        plan = control.call("summary_preview", token, method="extract", versions=[source])
        done = control.call("summary_run", token, ticket=plan["ticket"], confirmed=True)
        assert done["saved"] == 1 and done["requests"] == 0
        cards = await call("summaries")
        assert cards["items"][0]["excerpts"] == ["SYNTHETIC_TEXT"] and "habitat_read" in cards["notice"]
        assert "summary_" not in str(cards) and "下一段呢？" not in str(cards)
        assert (await call("remember", True, **memory))["error"] == "DENIED"
        result = await call("read", entry_id=item["id"], revision=item["head"])
        assert result["body"] == "SYNTHETIC_TEXT" and result["question"] == "下一段呢？"
        assert result["provenance"] == dict(writer="control", state="unreviewed", quote=None, marked_here=False)
        if role == "write":
            relay = await call("remember", **memory)
            assert relay == await call("remember", **memory)
            assert (await call("read", entry_id=relay["entry_id"]))["references"] == [source]
            assert (await call("backlinks", **source))["items"][0]["id"] == relay["entry_id"]
        else:
            assert (await call("remember", True, **memory))["error"] == "DENIED"
        control.call("assess", token, entry_id=item["id"], expected_revision=item["head"],
                     operation_id="warning", state="disputed", quote="SYNTHETIC_TEXT", note="LOCAL_REASON")
        historical = await call("read", entry_id=item["id"], revision=item["head"])
        assert historical["head_state"] == "disputed" and historical["provenance"]["state"] == "unreviewed"
        now = await call("read", entry_id=item["id"])
        assert now["provenance"] == dict(writer="control", state="disputed", quote="SYNTHETIC_TEXT", marked_here=True)
        assert "assessment_note" not in now and "LOCAL_REASON" not in str(now)
        bound = dict(entry_id=item["id"], expected_revision=now["head"])
        proposal = dict(**bound, operation_id="plan", plan="VERIFY_THIS 先查原记录。")
        if role == "read":
            assert (await call("suggest", True, **proposal))["error"] == "DENIED"
            await call("save", True, parent=root, name="只读", body="NO", operation_id="denied")
        else:
            assert (await call("save", True, **bound, operation_id="edit", body="NO"))["error"] == "DISPUTED"
            receipt = await call("suggest", **proposal)
            assert receipt["status"] == "suggested" and receipt["revision"] == now["head"]
            assert receipt == await call("suggest", **proposal)
            again = await call("read", entry_id=item["id"])
            assert again["head"] == now["head"] and "suggestions" not in again and "VERIFY_THIS" not in str(again)
            assert (await call("prepare_publication", True, entry_id=item["id"],
                               revision=now["head"], content="SYNTHETIC_TEXT"))["error"] == "DISPUTED"
        control.call("pause", token)
        await call("recent", True)
        exported = control.call("export", token)
        assert len(exported["versions"]) == (3 if role == "write" else 2) and "LOCAL_REASON" not in str(exported)
        assert [s["plan"] for s in exported["suggestions"]] == ([proposal["plan"]] if role == "write" else [])
        control.call("leave", token)


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("assertions required")
    with tempfile.TemporaryDirectory(prefix="oscilla-sdk-") as work:
        with habitat(Path(work) / "home", endpoint(port())) as app:
            for role in ('read', 'write'):
                asyncio.run(exercise(app.number, app, role))
        asyncio.run(exercise(app.number))
    print("PASS: MCP pairing, catalog, read-only, private assessment, protected write, separate suggestion, pause, shutdown")
