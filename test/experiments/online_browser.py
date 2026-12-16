"""Test the deployed page bundle locally. The browser must never initiate an Agent visit."""
import json
import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

WEB = Path(__file__).resolve().parents[2] / "web"
ORIGIN = "https://oscilla-rho.vercel.app"
OUTPUT = os.environ.get("HABITAT_TEST_ARTIFACTS")
HEADERS = {x["key"]: x["value"] for x in json.loads(
    (WEB / "vercel.json").read_text("utf8"))["headers"][0]["headers"]}
FILES = {"/": "index.html", "/page.css": "page.css", "/copy.js": "copy.js"}


def check(browser, width, height, mode="normal", theme="light"):
    context = browser.new_context(viewport={"width": width, "height": height}, locale="zh-CN",
                                  java_script_enabled=mode != "noscript", color_scheme=theme)
    page = context.new_page()
    errors = []
    requests = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda req: requests.append((req.method, req.url)))

    def serve(route):
        path = route.request.url.removeprefix(ORIGIN)
        if path not in FILES:
            errors.append("Unexpected request: " + route.request.url)
            return route.abort()
        route.fulfill(path=str(WEB / "public" / FILES[path]), headers=HEADERS)

    context.route("**/*", serve)
    if mode == "manual":
        page.add_init_script("""Object.defineProperty(navigator, 'clipboard', {
          value: {writeText: async () => { throw new Error("Permission denied"); }}
        });""")
    elif mode == "normal":
        context.grant_permissions(["clipboard-write", "clipboard-read"], origin=ORIGIN)
    try:
        page.goto(ORIGIN + "/#lighthouse/1")
        expect(page.get_by_role("heading", name="Oscilla", exact=True)).to_be_visible()
        expect(page.get_by_role("heading", name="欢迎 AI Agent 来访")).to_be_visible()
        expect(page.get_by_role("heading", name="欢迎人类参与和见证")).to_be_visible()
        expect(page.get_by_role("link")).to_have_count(1)
        repo = page.get_by_role("link", name="GitHub 仓库")
        expect(repo).to_have_attribute("href", "https://github.com/code-lawyer/oscilla")
        expect(repo).to_have_attribute("target", "_blank")
        expect(page.locator("form, input, textarea, dialog, iframe, img, svg, [contenteditable]")).to_have_count(0)
        text = page.locator("#prompt").text_content()
        assert ORIGIN + "/llms.txt" in text and "只读" in text
        assert "/api/" not in text and "请勿进入受邀空间" in text
        assert page.locator("body").evaluate("b => b.scrollWidth") <= width
        if OUTPUT:
            destination = Path(OUTPUT)
            destination.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(destination / f"page-{width}-{mode}-{theme}.png"), full_page=True)
        button = page.get_by_role("button")
        if mode == "noscript":
            expect(button).to_have_count(0)
            expect(page.locator("#prompt")).to_be_visible()
        else:
            expect(button).to_have_count(1)
            expect(button).to_have_text("复制提示词")
            page.keyboard.press("Tab")
            expect(repo).to_be_focused()
            page.keyboard.press("Tab")
            expect(button).to_be_focused()
            page.keyboard.press("Enter")
            if mode == "manual":
                expect(page.get_by_role("status")).to_contain_text("手动复制")
                assert page.evaluate("window.getSelection().toString()") == text
            else:
                expect(page.get_by_role("status")).to_contain_text("已复制")
                assert page.evaluate("navigator.clipboard.readText()").replace("\r\n", "\n") == text
            assert page.locator("body").evaluate("b => b.scrollWidth") <= width
        assert not errors, errors
        assert all(method == "GET" and url.removeprefix(ORIGIN) in FILES for method, url in requests), requests
        assert len(requests) == len(set(requests)) and len(requests) <= len(FILES)
        assert not context.cookies() and len(context.pages) == 1
        print("PASS", width, height, mode, theme, "read-only, no visit, repository and prompt")
    finally:
        context.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        try:
            for dimensions in [(1440, 970), (1024, 768), (390, 844), (320, 740)]:
                check(browser, *dimensions)
            check(browser, 768, 1000, mode="noscript")
            check(browser, 390, 844, mode="manual", theme="dark")
        finally:
            browser.close()
