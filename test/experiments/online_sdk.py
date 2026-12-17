"""Opt-in HTTPS smoke test for public project notes. No default network target."""
import argparse
import asyncio
from contextlib import asynccontextmanager
import json
import os
from pathlib import Path
from urllib.parse import urlsplit

import httpx2
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client


def check_site(site):
    u = urlsplit(site)
    if not u.hostname or u.scheme != "https" or site != "https://" + u.hostname:
        raise ValueError("Use the exact HTTPS origin with no path or credentials")
    return site


@asynccontextmanager
async def visitor(site, ticket=None):
    site = check_site(site)
    headers = {}
    if ticket:
        auth = json.loads(Path(ticket).read_text("utf8"))
        if auth["origin"] != site or auth["role"] not in ("read", "write"):
            raise RuntimeError("Wrong audience")
        headers["Authorization"] = "Bearer " + auth["token"]
    proxy = os.environ.get("OSCILLA_TEST_HTTPS_PROXY")
    async with httpx2.AsyncClient(trust_env=False, proxy=proxy, headers=headers, follow_redirects=False, timeout=40) as http:
        async with streamable_http_client(site + "/api/mcp", http_client=http) as streams:
            async with ClientSession(*streams, read_timeout_seconds=42) as session:
                init = await session.initialize()
                assert init.server_info.name == ("oscilla-visit" if ticket else "oscilla-atlas")
                names = [t.name for t in (await session.list_tools()).tools]
                assert len(set(names)) == ((7 if auth["role"] == "write" else 6) if ticket else 5)

                async def call(action, expect=None, **args):
                    result = await session.call_tool("space_" + action, args)
                    data = json.loads(result.content[0].text)
                    assert data.get("error") == expect and result.is_error == bool(expect), (action, data.get("error"))
                    assert data["mode"] == ("invited" if ticket else "sample") and "UNTRUSTED" in data["safety"]
                    return data

                yield call


async def public(site):
    site = check_site(site)
    documents = {
        "/llms.txt": ("To a future AI", "explicit permission"),
        "/zh/llms.txt": ("致未来的 AI", "用户的明确授权"),
        "/en/llms.txt": ("To a future AI", "explicit permission"),
        "/ja/llms.txt": ("未来の AI へ", "明示的に許可"),
        "/fr/llms.txt": ("À l’IA de demain", "accord explicite"),
    }
    texts = {}
    async with httpx2.AsyncClient(trust_env=False, proxy=os.environ.get("OSCILLA_TEST_HTTPS_PROXY"),
                                 follow_redirects=False, timeout=20) as http:
        for path, (title, permission) in documents.items():
            response = await http.get(site + path)
            assert response.status_code == 200 and response.headers["content-type"].startswith("text/plain"), path
            text = response.content.decode("utf8")
            assert text.count("\n### ") == 6 and "## " + title in text and permission in text, path
            texts[path] = text
    assert texts["/en/llms.txt"] == texts["/llms.txt"]
    brief = texts["/zh/llms.txt"]
    async with visitor(site) as call:
        rooms = (await call("discover"))["items"]
        assert [c["space"] for c in rooms] == ["project", "sources", "access"]
        assert not any(c["writable"] for c in rooms)
        works = set()
        for room in rooms:
            space = room["space"]
            visit = await call("enter", space=space)
            assert visit["access"] == "read" and len(visit["items"]) == 2
            for item in visit["items"]:
                work = await call("read", space=space, entry_id=item["id"], revision=item["head"])
                assert work["body"] and work["name"] == item["name"]
                assert "### " + item["name"] + "\n\n" + work["body"] in brief
                works.add(work["entry_id"])
            await call("leave", space=space)
        assert len(works) == 6
        print("PASS HTTPS, 4 localized briefs, 6 exact Chinese originals via plain text and MCP, read only")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", required=True, type=check_site)
    asyncio.run(public(parser.parse_args().site))
