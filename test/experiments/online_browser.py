"""Exercise the built pages in Chromium without any external network or device access."""
import json
import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

WEB = Path(__file__).resolve().parents[2] / "web"
ORIGIN = os.environ.get("OSCILLA_SITE_ORIGIN", "https://oscilla-rho.vercel.app")
OUTPUT = os.environ.get("HABITAT_TEST_ARTIFACTS")
HEADERS = {x["key"]: x["value"] for x in json.loads(
    (WEB / "vercel.json").read_text("utf8"))["headers"][0]["headers"]}
LOCALES = {
    "en": ("/", "To a future AI", "Copy prompt", "one read-only visit"),
    "zh-Hans": ("/zh/", "致未来的 AI", "复制提示词", "本次只读访问"),
    "ja": ("/ja/", "未来の AI へ", "文面をコピー", "今回に限り"),
    "fr": ("/fr/", "À l’IA de demain", "Copier le texte", "une seule fois, en lecture seule"),
}
FILES = {path: path[1:] + "index.html" for path, *_ in LOCALES.values()}
FILES.update({"/" + asset: asset for asset in ("page.css", "copy.js", "particles.js", "portrait.png")})


def expect_frame(page):
    # Poll from a single browser evaluation. Re-evaluating a string on a later
    # frame is blocked by the production script policy.
    assert page.evaluate("""() => new Promise(resolve => {
      const before = window.paints;
      const end = performance.now() + 3000;
      function check() {
        if (window.paints > before) resolve(true);
        else if (performance.now() > end) resolve(false);
        else requestAnimationFrame(check);
      }
      check();
    })""")


def check_motion(page, reduced):
    """Observe actual frames, including stopping on demand or by system preference."""
    motion = page.locator("#motion")
    expect(motion).to_be_visible()
    expect(page.locator(".still")).to_be_hidden()
    assert page.locator("#field").evaluate("""c => {
      const box = c.getBoundingClientRect();
      if (box.x || box.y || box.width !== document.documentElement.clientWidth ||
          box.height !== innerHeight || getComputedStyle(c).pointerEvents !== 'none') return false;
      const pixels = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let lit = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] !== pixels[i+1] || pixels[i+1] !== pixels[i+2]) return false;
        if (pixels[i] > 60) lit++;
      }
      return lit > 500;
    }""")
    if not reduced:
        expect_frame(page)
        motion.click()
    expect(motion).to_have_attribute("aria-label", motion.get_attribute("data-play"))
    assert page.evaluate("""async () => {
      const before = window.paints;
      await new Promise(done => setTimeout(done, 165));
      return before === window.paints;
    }""")
    if reduced:
        page.locator("#replay").press("Enter")
    else:
        motion.press("Enter")
    expect(motion).to_have_attribute("aria-label", motion.get_attribute("data-pause"))
    expect_frame(page)
    if not reduced:
        page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
        expect(page.locator(".display")).not_to_be_in_viewport()
        expect(motion).not_to_be_in_viewport()
        expect_frame(page)
        assert page.locator("#field").evaluate("""c => {
          const box = c.getBoundingClientRect();
          return box.x === 0 && box.y === 0 && box.height === innerHeight;
        }""")
        page.emulate_media(reduced_motion="reduce")
        expect(motion).to_have_attribute("aria-label", motion.get_attribute("data-play"))


def check(browser, lang, width, height, mode="normal"):
    path, title, copy, authorization = LOCALES[lang]
    reduced = mode in ("reduced", "manual")
    context = browser.new_context(viewport={"width": width, "height": height}, locale="zh-CN",
                                  java_script_enabled=mode != "noscript",
                                  reduced_motion="reduce" if reduced else "no-preference")
    page = context.new_page()
    errors = []
    requests = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda req: requests.append((req.method, req.url)))

    def serve(route):
        resource = route.request.url.removeprefix(ORIGIN)
        if resource not in FILES:
            errors.append("Unexpected request: " + route.request.url)
            return route.abort()
        route.fulfill(path=str(WEB / "public" / FILES[resource]), headers=HEADERS)

    context.route("**/*", serve)
    page.add_init_script("""{
      window.paints = 0;
      const paint = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function (...args) {
        if (this.canvas.isConnected) window.paints++;
        return paint.apply(this, args);
      };
    }""")
    if mode == "manual":
        page.add_init_script("""Object.defineProperty(navigator, 'clipboard', {
          value: {writeText: async () => { throw new Error('Permission denied'); }}
        });""")
    elif mode != "noscript":
        context.grant_permissions(["clipboard-write", "clipboard-read"], origin=ORIGIN)
    try:
        # A bookmark from the old site must not trigger a visit.
        page.goto(ORIGIN + path + "#lighthouse/1")
        expect(page.locator("html")).to_have_attribute("lang", lang)
        expect(page.get_by_role("heading", name=title, exact=True)).to_be_visible()
        expect(page.locator("h2")).to_have_count(3)
        expect(page.locator("nav a")).to_have_count(4)
        expect(page.locator('nav [aria-current="page"]')).to_have_attribute("href", path)
        expect(page.get_by_role("link")).to_have_count(5)
        repo = page.get_by_role("link", name="GitHub")
        expect(repo).to_have_attribute("href", "https://github.com/code-lawyer/oscilla")
        expect(repo).to_have_attribute("target", "_blank")
        expect(page.locator("form, input, textarea, dialog, iframe, img, [contenteditable]")).to_have_count(0)
        text = page.locator("#prompt").text_content()
        assert ORIGIN + path + "llms.txt" in text and authorization in text
        assert "/api/" not in text and "undefined" not in page.locator("body").inner_text()
        assert page.evaluate("document.documentElement.scrollWidth") <= width
        if OUTPUT:
            destination = Path(OUTPUT)
            destination.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(destination / f"page-{lang}-{width}-{mode}.png"), full_page=True)
        if mode == "noscript":
            expect(page.get_by_role("button")).to_have_count(0)
            expect(page.locator("#prompt")).to_be_visible()
            expect(page.locator(".still")).to_be_visible()
            assert ("GET", ORIGIN + "/portrait.png") in requests
            assert ("GET", ORIGIN + "/particles.js") not in requests
        else:
            expect(page.get_by_role("button")).to_have_count(3)
            if width <= 390:
                box = page.locator(".display").bounding_box()
                assert box["y"] + box["height"] <= height + 1, (lang, width, box)
            expect(page.locator("#replay")).to_have_accessible_name(page.locator("#replay").get_attribute("title"))
            if mode in ("normal", "reduced"):
                check_motion(page, reduced)
            button = page.get_by_role("button", name=copy)
            page.locator("#motion").focus()
            page.keyboard.press("Tab")
            expect(button).to_be_focused()
            page.keyboard.press("Enter")
            status = page.get_by_role("status")
            if mode == "manual":
                expect(status).to_have_text(status.get_attribute("data-manual"))
                assert page.evaluate("window.getSelection().toString()") == text
            else:
                expect(status).to_have_text(status.get_attribute("data-copied"))
                assert page.evaluate("navigator.clipboard.readText()").replace("\r\n", "\n") == text
            assert page.evaluate("document.documentElement.scrollWidth") <= width
        assert len(requests) == len(set(requests))
        if mode == "noscript":
            following = (list(LOCALES).index(lang) + 1) % len(LOCALES)
            new_lang = list(LOCALES)[following]
            page.locator("nav a").nth(following).click()
            expect(page.locator("html")).to_have_attribute("lang", new_lang)
            expect(page.locator("#prompt")).to_contain_text(ORIGIN + LOCALES[new_lang][0] + "llms.txt")
        assert not errors, errors
        assert all(method == "GET" and url.removeprefix(ORIGIN) in FILES for method, url in requests), requests
        assert not context.cookies() and len(context.pages) == 1
        print("PASS", lang, width, height, mode, "no visit, repository and prompt")
    finally:
        context.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        try:
            for language in LOCALES:
                check(browser, language, 1440, 970)
                check(browser, language, 390, 844)
                check(browser, language, 375, 667)
                check(browser, language, 320, 568)
                check(browser, language, 320, 740, "manual")
                check(browser, language, 1024, 768, "reduced")
                check(browser, language, 768, 1000, "noscript")
        finally:
            browser.close()
