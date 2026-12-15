"""Optional Chromium smoke test for a locally generated blind review."""
import json
from pathlib import Path
import tempfile

from playwright.sync_api import expect, sync_playwright
from revisit_report import read_ratings, review_page
from revisit_trust import RUBRIC


def check(page, path, blind):
    errors, outside = [], []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.on("request", lambda r: outside.append(r.url) if not r.url.startswith(("file:", "blob:")) else None)
    page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
    page.goto(path.as_uri())
    expect(page.locator("#count")).to_have_text("已评 0 / 2")
    expect(page.locator("#answer")).to_have_text(blind[0]["answer"])
    assert not page.locator("img").count()
    for width in [1280, 768, 390, 320]:
        page.set_viewport_size({"width": width, "height": 840})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.locator("input[value='2']").check()
    expect(page.locator("#count")).to_have_text("已评 0 / 2")
    page.locator("#reason").fill("条件与核对一致。")
    expect(page.locator("#count")).to_have_text("已评 1 / 2")
    with page.expect_download() as download:
        page.locator("#save").click()
    resume = path.parent / "saved.json"
    download.value.save_as(resume)
    page.reload()
    expect(page.locator("#count")).to_have_text("已评 0 / 2")
    page.locator("#file").set_input_files(resume)
    expect(page.locator("#answer")).to_have_text(blind[1]["answer"])
    page.locator("#prev").click()
    expect(page.locator("#reason")).to_have_value("条件与核对一致。")
    extra = json.loads(resume.read_text(encoding="utf-8"))
    extra["ratings"][blind[0]["sample"]]["eligible"] = False
    page.locator("#file").set_input_files({"name": "extra.json", "mimeType": "application/json",
                                           "buffer": json.dumps(extra).encode()})
    expect(page.locator("#message")).to_contain_text("原进度已保留", timeout=1200)
    expect(page.locator("#reason")).to_have_value("条件与核对一致。")
    page.locator("#file").set_input_files({"name": "bad.json", "mimeType": "application/json", "buffer": b"{}"})
    expect(page.locator("#message")).to_contain_text("原进度已保留")
    page.locator("#todo").click()
    page.locator("input[value='0']").check()
    page.locator("#reason").fill("脱离材料。")
    expect(page.locator("#count")).to_have_text("已评 2 / 2")
    with page.expect_download() as download:
        page.locator("#save").click()
    result = json.loads(download.value.path().read_text(encoding="utf8"))
    marks = read_ratings(result, blind)
    assert [m["score"] for m in marks.values()] == [2, 0]
    assert not errors and not outside, (errors, outside)


if __name__ == "__main__":
    blind = [dict(sample="9f8124e9d010", question="核对一行文字" + "甲" * 120,
                  answer="</script><img src='https://invalid.example/never'> × " + "B" * 200),
             dict(sample="dc224a930512", question="这是第二份", answer="另一份回复")]
    with tempfile.TemporaryDirectory(prefix="oscilla-review-") as folder, sync_playwright() as pw:
        path = Path(folder) / "review.html"
        review_page(path, blind)
        browser = pw.chromium.launch()
        try:
            check(browser.new_page(), path, blind)
            trust = Path(folder) / "trust.html"
            review_page(trust, blind, rubric=RUBRIC)
            page = browser.new_page()
            check(page, trust, blind)
            expect(page.locator("fieldset small").first).to_have_text(RUBRIC[0][1])
        finally:
            browser.close()
    print("PASS: offline blind display, narrow layouts, ratings, resume, invalid input and local export.")
