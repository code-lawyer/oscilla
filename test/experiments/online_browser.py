"""Local renderer regression for the exact public bundle. No remote sites or live account."""
import json
import os
from pathlib import Path
import subprocess

from playwright.sync_api import sync_playwright, expect

WEB = Path(__file__).resolve().parents[2] / "web"
OUTPUT = os.environ.get("HABITAT_TEST_ARTIFACTS")
ORIGIN = "https://atlas.test"
NODE = """import {rpc} from './lib/rpc.mjs';
import {createInterface} from 'node:readline';
for await(const line of createInterface({input:process.stdin})) console.log(JSON.stringify(await rpc(JSON.parse(line))));
"""


def check(browser, broker, width, height):
    page = browser.new_page(viewport={"width": width, "height": height}, reduced_motion="reduce", locale="zh-CN")
    problems = []
    page.on("pageerror", lambda error: problems.append(str(error)))
    fail = False

    def route(r):
        nonlocal fail
        req = r.request
        assert req.url.startswith(ORIGIN + "/")
        path = req.url[len(ORIGIN):]
        if path == "/api/mcp":
            if fail:
                fail = False
                return r.fulfill(status=503, body="{}")
            broker.stdin.write(req.post_data + "\n")
            broker.stdin.flush()
            return r.fulfill(content_type="application/json", body=broker.stdout.readline())
        name = path[1:] or "index.html"
        if name not in ("index.html", "atlas.css", "atlas.js", "mark.svg", "chart.svg"):
            problems.append("unexpected asset " + name)
            return r.abort()
        return r.fulfill(path=str(WEB / "public" / name))

    page.route("**/*", route)
    page.goto(ORIGIN)
    expect(page.locator("#work")).to_have_text("灯熄灭的那一刻")
    expect(page.locator(".island")).to_have_count(3)
    assert page.locator("body").evaluate("(el) => el.scrollWidth") <= width
    if OUTPUT:
        out = Path(OUTPUT)
        out.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(out / f"atlas-{width}.png"), full_page=True)
    page.get_by_role("button", name="潮汐湾").click()
    expect(page.locator("#work")).to_have_text("退潮留下的地图")
    page.locator("#next").click()
    expect(page.locator("#work")).to_have_text("一枚贝壳的两面")
    page.reload()
    expect(page.locator("#work")).to_have_text("一枚贝壳的两面")
    page.locator("#prev").click()
    expect(page.locator("#counter")).to_have_text("01 / 02")
    page.locator("#shuffle").click()
    expect(page.locator("#room")).not_to_have_text("潮汐湾")
    expect(page.locator("#page")).to_have_attribute("aria-busy", "false")
    page.locator("#agent").click()
    expect(page.locator("#url")).to_have_value(ORIGIN + "/api/mcp")
    expect(page.locator("#info")).to_be_visible()
    page.keyboard.press("Escape")
    page.locator("#about").click()
    expect(page.locator("#principle")).to_be_visible()
    page.locator("#close").click()
    fail = True
    page.locator("#next").click()
    expect(page.locator("#retry")).to_be_visible()
    page.locator("#retry").click()
    expect(page.locator("#page")).to_have_attribute("aria-busy", "false")
    expect(page.locator("#body p").first).to_be_visible()
    assert not problems, problems
    page.close()
    print("PASS atlas", width, height, "navigation, deep link, dialog, offline retry, no external calls")


if __name__ == "__main__":
    with subprocess.Popen(["node", "--input-type=module", "-e", NODE], cwd=WEB, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, text=True, encoding="utf8") as broker, sync_playwright() as pw:
        try:
            chromium = pw.chromium.launch()
            for dimensions in [(1440, 970), (1024, 768), (390, 844), (320, 740)]:
                check(chromium, broker, *dimensions)
            chromium.close()
        finally:
            broker.stdin.close()
