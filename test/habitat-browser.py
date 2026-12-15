"""Optional browser acceptance test. npm run build, then python test/habitat-browser.py.

Uses Playwright Chromium, temporary profiles and two local Node processes.
Only synthetic content can reach the temporary Ocean, which has no peers.
"""
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from threading import Event, Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ARTIFACTS = os.getenv("HABITAT_TEST_ARTIFACTS")
MARKER = "LOCAL-MARKER-75291"
PUBLIC = "第三天如果有雾，如何区分天气与设备的影响？"


def free_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def start(script, **variables):
    env = {k: v for k, v in os.environ.items() if not k.startswith("HABITAT_SUMMARY_")}
    return subprocess.Popen(["node", script], cwd=ROOT, env={**env, **variables},
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf-8",
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))


def stop(proc):
    if proc.poll() is None:
        proc.terminate()
    proc.wait(timeout=8)


def service(data, port, target, **options):
    proc = start("dist/bridge/server.js", HABITAT_HOME=str(data), HABITAT_PORT=str(port), HABITAT_OCEAN=target, **options)
    for _ in range(4):
        line = proc.stdout.readline()
        code = re.search(r"[0-9A-F]{4}(?:-[0-9A-F]{4}){4}", line)
        if code:
            return proc, code[0]
    stop(proc)
    raise RuntimeError("Local console failed to start")


def ocean(target):
    with urllib.request.urlopen(target + "/api/traces", timeout=3) as response:
        return json.load(response)["traces"]


def capture(page, name):
    if ARTIFACTS:
        page.screenshot(path=str(Path(ARTIFACTS) / (name + ".png")), full_page=True)


def click(page, label):
    page.get_by_role("button", name=label, exact=True).click()


def enter(page, code, create=True):
    if create:
        click(page, "初次来访")
        page.locator("#space-name").fill("潮汐手记")
    else:
        expect(page.locator("#return")).to_have_attribute("aria-pressed", "true")
    page.locator("#pass").fill(code)
    page.locator("#enter").click()
    expect(page.locator(".letter")).to_contain_text("致来到这里的陌生智能")
    expect(page.locator("#pass")).to_have_value("")
    expect(page.locator("#usage")).to_contain_text("保留到删除")
    expect(page.locator("#activity")).to_contain_text("Agent 访问中 0")


def check_first_entry_retry(page, code):
    """Once the service accepts the signature, a reload must not orphan the new space."""
    created = []

    def drop_response(route):
        reply = route.fetch(max_retries=0)
        assert reply.status == 200
        created.append(reply.json()["space"])
        route.abort("failed")

    page.route("**/control/enter", drop_response, times=1)
    click(page, "初次来访")
    page.locator("#space-name").fill("潮汐手记")
    page.locator("#pass").fill(code)
    page.locator("#enter").click()
    expect(page.locator("#gate-error")).not_to_be_empty()
    assert len(created) == 1
    page.reload()
    expect(page.locator("#space-list option")).to_have_count(1)
    expect(page.locator("#space-list")).to_contain_text("待确认")
    with page.expect_response("**/control/enter") as result:
        enter(page, code, create=False)
    assert result.value.json()["space"] == created[0]


PLAN = "PLAN-845 <b>待复核</b> 核查每次读数的原始记录。"


class CheckingPlan:
    failure = None
    calls = 0

    def exchange(self, _url, body):
        self.calls += 1
        text = body["messages"][1]["content"]
        assert "暂缺原始记录" not in text and PLAN not in text
        if self.calls == 1:
            assert MARKER not in text and "READ 1" in text
            reply = "READ 1"
        else:
            assert self.calls == 2 and MARKER in text and "核查建议" in text
            reply = "CHECK\n" + PLAN
        return {"choices": [{"finish_reason": "stop", "message": {"role": "assistant", "content": reply}}]}


def visit_model(page, local_port, mode, *, think=False, fixture=False):
    """Optional, with an explicitly provided offline lab model. No external services."""
    if fixture:
        sys.path.insert(0, str(ROOT / "test" / "experiments"))
        try:
            from revisit_observer import instrument
        finally:
            sys.path.pop(0)
        def model(_tag):
            return instrument("http://127.0.0.1:1", CheckingPlan())
    elif think:
        assert mode == "revisit"
        sys.path.insert(0, str(ROOT / "test" / "experiments"))
        try:
            from revisit_compare import configurable_model as model
        finally:
            sys.path.pop(0)
    else:
        from experiments.local_lab import model
    with model("B" if mode == "fork" else "A") as url:
        env = {**os.environ, "HABITAT_MODEL_PORT": url.rsplit(":", 1)[1],
               "HABITAT_MODEL_NAME": "lab", "HABITAT_PORT": str(local_port)}
        args = ["node", "dist/bridge/visitor.js", "--" + mode] + (["--think"] if think else [])
        client = subprocess.Popen(args, cwd=ROOT, env=env,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.PIPE,
                                  encoding="utf-8", creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        try:
            for _ in range(5):
                code = re.search(r"[A-F0-9]{4}(?:-[A-F0-9]{4}){2}", client.stdout.readline())
                if code:
                    break
            assert code
            click(page, "Agent 访问")
            page.locator("input[name=code]").fill(code[0])
            page.locator("input[name=processor]").fill("合成本机实验 lab")
            page.locator("select[name=role]").select_option("read" if mode == "explore" else "write")
            if mode in ("explore", "revisit"):
                expect(page.get_by_role("checkbox", name=re.compile("从《北岸的雾》"))).not_to_be_checked()
            if mode == "continue":
                page.get_by_role("checkbox", name=re.compile("从《北岸的雾》")).check()
            page.get_by_role("checkbox", name=re.compile("我确认本次会话")).check()
            click(page, "允许本次访问")
            expect(page.get_by_role("button", name="撤销", exact=True)).to_be_visible()
            expect(page.locator("#activity")).to_contain_text("Agent 访问中 1")
            click(page, "关闭窗口")
            out, err = client.communicate("\n", timeout=140)
            assert client.returncode == 0, err
            assert MARKER not in out + err and "visit_" not in out + err
            if "核查建议已单独保存" in out:
                assert PLAN not in out + err
                print(mode, "separate checking plan", "fixture" if fixture else "live", flush=True)
                return "suggested"
            saved = "已保存在本机" in out
            assert saved or "本次未新增作品" in out
            print(mode + (" --think" if think else ""), "saved" if saved else "read only" if "已选读" in out else "left", flush=True)
            return saved
        finally:
            stop(client)


def check_pending_save(page):
    """An in-flight save must protect every field, then restore the draft on failure."""
    click(page, "欢迎信")
    click(page, "写一封信")
    page.locator("[name=name]").fill("等待回执")
    body = page.locator("textarea[name=body]")
    body.fill("提交前的文字")
    pending = []
    page.route("**/control/save", lambda route: pending.append(route), times=1)
    with page.expect_request("**/control/save"):
        click(page, "保存到本机")
    expect(body).not_to_be_editable(timeout=1200)
    for name in ("name", "question", "tags", "reason"):
        expect(page.locator(f"#paper [name={name}]")).not_to_be_editable()
    pending[0].fulfill(status=409, json={"error": "CONFLICT"})
    expect(body).to_be_editable()
    expect(body).to_have_value("提交前的文字")
    expect(page.locator("#paper")).to_contain_text("当前输入仍在")
    body.fill("失败后继续修订")
    click(page, "保存到本机")
    expect(page.locator("article.reading")).to_have_text("失败后继续修订")
    click(page, "继续修订")
    body.fill("已修改")
    page.route("**/control/read", lambda route: pending.append(route), times=1)
    with page.expect_request("**/control/read"):
        click(page, "保存新版本")
    expect(body).not_to_be_editable()
    pending[-1].continue_()
    expect(page.locator("article.reading")).to_have_text("已修改")
    click(page, "继续修订")
    body.fill("回读中断")
    page.route("**/control/read", lambda route: route.abort(), times=1)
    click(page, "保存新版本")
    expect(page.locator("#paper")).to_contain_text("已保存，刷新失败")
    expect(body).not_to_be_editable(timeout=1000)
    expect(page.get_by_role("button", name="保存新版本")).to_have_count(0)
    click(page, "重新读取已保存版本")
    expect(page.locator("article.reading")).to_have_text("回读中断")


def check_pending_assessment(page):
    click(page, "欢迎信")
    click(page, "写一封信")
    page.locator("[name=name]").fill("核对回执")
    page.locator("[name=body]").fill("待核对的文字")
    click(page, "保存到本机")
    click(page, "核对与标记")
    page.locator("dialog [name=state]").select_option("disputed")
    note = page.locator("dialog [name=note]")
    note.fill("原始备注")
    pending = []
    page.route("**/control/assess", lambda r: pending.append(r), times=1)
    with page.expect_request("**/control/assess"):
        click(page, "保存标记")
    for field in ("note", "quote", "state"):
        expect(page.locator(f"dialog [name={field}]")).to_be_disabled(timeout=1100)
    pending[0].fulfill(status=409, json={"error": "CONFLICT"})
    expect(note).to_be_editable()
    expect(note).to_have_value("原始备注")
    note.fill("重试后的备注")
    page.route("**/control/open", lambda r: pending.append(r), times=1)
    with page.expect_request("**/control/open"):
        click(page, "保存标记")
    click(page, "继续修订")
    body = page.locator("#paper [name=body]")
    body.fill("刚打开的新草稿")
    with page.expect_response("**/control/open"):
        pending[-1].continue_()
    # A subsequent user action must not let the old route replace this editor.
    click(page, "Agent 访问")
    click(page, "关闭窗口")
    expect(body).to_have_value("刚打开的新草稿")
    click(page, "保存新版本")
    expect(page.locator("#paper")).to_contain_text("当前输入仍在")
    expect(body).to_have_value("刚打开的新草稿")
    page.once("dialog", lambda d: d.accept())
    click(page, "欢迎信")


def check_history(page):
    click(page, "欢迎信")
    click(page, "写一封信")
    page.locator("[name=name]").fill("历史起点")
    page.locator("[name=body]").fill("甲")
    page.locator("[name=reason]").fill("第一份底稿")
    click(page, "保存到本机")
    click(page, "继续修订")
    page.locator("[name=body]").fill("乙")
    click(page, "保存新版本")
    click(page, "版本历史")
    page.get_by_text("第一份底稿", exact=True).click()
    expect(page.locator("article.reading")).to_have_text("甲")
    click(page, "Agent 访问")
    attach = page.get_by_role("checkbox", name=re.compile("从《历史起点》"))
    opt_in = page.get_by_role("checkbox", name=re.compile("允许从此历史版续写"))
    attach.check()
    expect(opt_in).to_be_disabled(timeout=1200)
    page.locator("dialog [name=role]").select_option("write")
    expect(opt_in).not_to_be_checked()
    opt_in.check()
    attach.uncheck()
    expect(opt_in).to_be_disabled()
    expect(opt_in).not_to_be_checked()
    attach.check()
    page.locator("dialog [name=code]").fill("1111-2222-3333")
    page.locator("dialog [name=processor]").fill("仅核对配对请求")
    page.get_by_role("checkbox", name=re.compile("我确认本次会话")).check()
    def pair():
        page.route("**/control/pair", lambda r: r.fulfill(status=403, json={"error": "DENIED"}), times=1)
        with page.expect_request("**/control/pair") as pending:
            click(page, "允许本次访问")
        expect(page.locator("dialog .error")).to_contain_text("授权无效")
        return pending.value.post_data_json
    default = pair()
    assert "start" in default and "history_head" not in default
    opt_in.check()
    grant = pair()
    assert grant["start"] == default["start"] and grant["history_head"] != grant["start"]["revision"]
    click(page, "关闭窗口")
    click(page, "从这版继续")
    expect(page.locator("[name=body]")).to_have_value("甲")
    page.locator("[name=body]").fill("甲的另一种结尾")
    page.locator("#paper input[type=checkbox]").check()
    click(page, "保存新版本")
    expect(page.locator("article.reading")).to_have_text("甲的另一种结尾")
    with page.expect_download() as download:
        click(page, "导出本篇")
    versions = json.loads(download.value.path().read_text(encoding="utf-8"))["versions"]
    assert [v["body"] for v in versions] == ["甲", "乙", "甲的另一种结尾"]
    assert versions[2]["previous"] == versions[1]["revision"]
    assert versions[2]["based_on"] == versions[0]["revision"]
    click(page, "查看接续起点")
    expect(page.locator("article.reading")).to_have_text("甲")
    click(page, "回到当前版本")
    click(page, "核对与标记")
    page.locator("dialog [name=state]").select_option("disputed")
    page.locator("dialog [name=note]").fill("当前版本有疑问")
    click(page, "保存标记")
    expect(page.locator("#paper .assessment")).to_contain_text("存疑")
    click(page, "版本历史")
    page.get_by_text("第一份底稿", exact=True).click()
    expect(page.locator("article.reading")).to_have_text("甲")
    click(page, "Agent 访问")
    expect(page.locator("dialog")).to_contain_text("存疑")
    expect(opt_in).to_have_count(0)
    expect(attach).to_be_enabled()
    click(page, "关闭窗口")


def check_metadata(page):
    """Metadata written by another client keeps its boundaries on a body-only edit."""
    click(page, "欢迎信")
    click(page, "写一封信")
    page.locator("[name=name]").fill("跨客户端字段")
    page.locator("textarea[name=body]").fill("原稿")
    question = "第一问？\r\n第二问？\n第三问？"
    tags = ["草稿，归档", "alpha,beta"]

    def seed(route):
        data = dict(route.request.post_data_json, question=question, tags=tags)
        route.continue_(post_data=json.dumps(data))

    def exported():
        with page.expect_download() as download:
            click(page, "导出本篇")
        return json.loads(download.value.path().read_text(encoding="utf-8"))["versions"][-1]

    page.route("**/control/save", seed, times=1)
    click(page, "保存到本机")
    click(page, "继续修订")
    page.locator("textarea[name=body]").fill("只改正文")
    click(page, "保存新版本")
    saved = exported()
    assert (saved["question"], saved["tags"]) == (question, tags)
    click(page, "继续修订")
    page.locator("[name=question]").fill("甲？\n乙？")
    page.locator("[name=tags]").fill("第一，二\nthird, fourth\n归档")
    click(page, "保存新版本")
    changed = exported()
    assert changed["question"] == "甲？\n乙？"
    assert changed["tags"] == ["第一，二", "third, fourth", "归档"]


def check_newlines(page):
    """Model and MCP works may have mixed line endings, even on one machine."""
    lines = ["先核对两次读数，", "再检查仪器编号。"]
    normalized, windows = "\n".join(lines), "\r\n".join(lines)
    original = normalized + "\n另一段\r\n" + windows
    click(page, "欢迎信")
    click(page, "写一封信")
    page.locator("input[name=name]").fill("多行核对")
    page.locator("textarea[name=body]").fill(original)

    def seed(route):
        data = route.request.post_data_json
        route.continue_(post_data=json.dumps(dict(data, body=original)))

    page.route("**/control/save", seed, times=1)
    click(page, "保存到本机")
    expect(page.locator("article.reading")).to_contain_text("另一段")

    def select_second(target):
        page.locator("dialog textarea[name=original]").evaluate("""(el, part) => {
            const offset = el.value.lastIndexOf(part);
            el.setSelectionRange(offset, offset + part.length);
        }""", normalized)
        expect(page.locator("dialog textarea[name=" + target + "]")).to_have_value(normalized)

    click(page, "核对与标记")
    page.locator("dialog select[name=state]").select_option("checked")
    select_second("quote")
    page.locator("dialog textarea[name=note]").fill("核过第二段原文。")
    click(page, "保存标记")
    expect(page.locator("#paper .assessment")).to_contain_text("仅原句已核对")
    with page.expect_download() as download:
        click(page, "导出本篇")
    current = json.loads(download.value.path().read_text(encoding="utf-8"))["versions"][-1]
    assert current["body"] == original and current["provenance"]["quote"] == windows
    click(page, "选取公开摘录")
    select_second("content")
    with page.expect_request("**/control/propose") as sent:
        click(page, "提交本地审核")
    assert sent.value.post_data_json["content"] == windows
    expect(page.locator("dialog")).to_contain_text("已包含核对原句")
    click(page, "关闭窗口")
    click(page, "继续修订")
    page.locator("textarea[name=tags]").fill("仅改标签")
    click(page, "保存新版本")
    click(page, "对照上一版")
    expect(page.locator("dialog")).to_contain_text("正文未变")
    click(page, "关闭窗口")


def check_memory_relay(page):
    """Use the real control UI and a synthetic pair of sources. No model or network service required."""
    page.set_viewport_size({"width": 1440, "height": 900})
    for n in (1, 2):
        click(page, "记忆导航")
        click(page, "写一份记忆")
        page.locator("[name=name]").fill("合读手稿" + str(n))
        page.locator(".optional-tags summary").click()
        page.locator("textarea[name=tags]").fill("钟声合读")
        page.locator("textarea[name=body]").fill(f"来源 {n} <img src='/do-not-render'>")
        click(page, "保存到本机")
        expect(page.locator(".memory-origin")).to_contain_text("本次来访")
    click(page, "记忆导航")
    click(page, "近期")
    page.locator(".guide-topics summary").click()
    click(page, "#钟声合读")
    expect(page.locator(".guide-rows .row")).to_have_count(2)
    for n in (1, 2):
        page.get_by_role("checkbox", name=re.compile(f"合读 合读手稿{n}")).check()
    click(page, "合读并另写（2）")
    expect(page.locator(".memory-material")).to_have_count(2)
    expect(page.locator(".memory-material img")).to_have_count(0)
    expect(page.locator(".memory-material input:checked")).to_have_count(0)
    page.get_by_role("checkbox", name=re.compile("引用这版《合读手稿2")).check()
    body = "# 两种猜想\n\n    第一行保留缩进  \n第二行\n"
    page.locator("textarea[name=body]").fill(body)
    click(page, "保存到本机")
    expect(page.locator(".memory-origin")).to_contain_text("引用 1 篇")
    expect(page.locator("article.reading")).to_have_text(body)
    with page.expect_download() as event:
        click(page, "下载 Markdown")
    result = event.value
    assert re.fullmatch(r"oscilla-memory-\d{4}-\d\d-\d\d-[\w-]{10}\.md", result.suggested_filename)
    text = result.path().read_bytes().decode("utf-8")
    head, doc = text.split("\n---\n", 1)
    assert doc == body and "writer: control" in head and "body_visit: stay_" in head
    assert head.count('"entry_id"') == 1 and "来源" not in text
    page.set_viewport_size({"width": 390, "height": 844})
    click(page, "查看接力")
    expect(page.locator("dialog")).to_contain_text("合读手稿2")
    expect(page.locator("dialog")).not_to_contain_text("合读手稿1")
    assert page.locator("dialog").evaluate("e => e.scrollWidth <= e.clientWidth")
    capture(page, "relay-mobile")
    page.locator("dialog .row .open").first.click()
    expect(page.locator("article.reading")).to_contain_text("来源 2")
    click(page, "查看接力")
    expect(page.locator("dialog")).to_contain_text("引用这版的当前作品")
    page.locator("dialog .row .open").first.click()
    expect(page.locator("article.reading")).to_have_text(body)
    click(page, "← 返回")
    expect(page.locator(".guide-rows")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    capture(page, "guide-mobile")
    click(page, "接力观察")
    expect(page.locator(".relay-totals")).to_contain_text("1 条可回读的引用")
    expect(page.locator(".relay-list .row")).to_have_count(1)
    expect(page.locator("#paper")).not_to_contain_text("两种猜想")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    capture(page, "observation-mobile")
    page.locator(".relay-list .row .open").first.click()
    expect(page.locator("article.reading")).to_have_text(body)
    click(page, "← 返回")
    expect(page.locator(".relay-list .row")).to_have_count(1)
    click(page, "多源汇合")
    expect(page.locator(".relay-list")).to_contain_text("暂无")
    click(page, "返回导航")
    expect(page.locator(".guide-rows .row")).to_have_count(2)


def check_summaries(page):
    """The ordinary console must work without any model configured."""
    page.set_viewport_size({"width": 1440, "height": 900})
    click(page, "记忆整理")
    page.get_by_label("按完整标签筛选").fill("钟声合读")
    click(page, "筛选")
    rows = page.locator(".summary-queue .row")
    expect(rows).to_have_count(2)
    expect(page.locator("#paper")).not_to_contain_text("do-not-render")
    expect(page.locator("#paper select[name=method]")).to_have_count(0)
    preview = page.get_by_role("button", name="预览整理", exact=True)
    expect(preview).to_be_disabled()
    for n in (1, 2):
        page.get_by_role("checkbox", name=f"整理 合读手稿{n}.md", exact=True).check()
    preview.click()
    expect(page.locator("dialog")).to_contain_text("模型请求 0 次")
    expect(page.locator("dialog")).not_to_contain_text("do-not-render")
    expect(page.locator("dialog")).to_contain_text("合读手稿2")
    click(page, "取消")
    expect(rows).to_have_count(2)
    preview.click()
    capture(page, "summaries-preview")
    click(page, "确认本次整理")
    cards = page.locator(".summary-card")
    expect(cards).to_have_count(2)
    expect(cards.first).to_contain_text("原文摘录")
    expect(cards.first).to_contain_text("来源 2 <img")
    expect(cards.first).to_contain_text("本次来访")
    expect(page.locator(".summary-card img")).to_have_count(0)
    capture(page, "summaries")
    cards.first.get_by_role("button", name="回读原文").click()
    expect(page.locator("article.reading")).to_contain_text("来源 2")
    click(page, "← 返回")
    expect(cards).to_have_count(2)
    page.set_viewport_size({"width": 360, "height": 820})
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    capture(page, "summaries-mobile")
    cards.first.get_by_role("button", name="撤回提要").click()
    click(page, "确认撤回")
    expect(cards).to_have_count(1)
    expect(cards.first).to_contain_text("来源 1")
    page.get_by_role("button", name=re.compile("待整理.*1")).click()
    expect(rows).to_have_count(1)
    rows.first.locator("button.open").click()
    expect(page.locator("article.reading")).to_contain_text("来源 2")


def check_model_summary(page, folder, target, local_port):
    """Opt-in only. Hold the first response mid-stream and observe a real socket cancellation."""
    started, aborted = Event(), Event()
    requests = []

    class Processor(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            self.connection.settimeout(8)
            requests.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            if len(requests) == 1:
                self.wfile.write(b"{")
                started.set()
                try:
                    if not self.connection.recv(1):
                        aborted.set()
                except ConnectionResetError:
                    aborted.set()
                return
            self.wfile.write(json.dumps({"choices": [{"finish_reason": "stop",
                "message": {"content": "作者记录了两次钟声。<img src='/never-render'>"}}]}).encode())

    with HTTPServer(("127.0.0.1", 0), Processor) as server:
        thread = Thread(target=server.serve_forever, args=(.05,), daemon=True)
        thread.start()
        proc = None
        try:
            proc, code = service(folder / "summary-home", local_port, target,
                                 HABITAT_SUMMARY_PORT=str(server.server_port), HABITAT_SUMMARY_MODEL="browser-model")
            page.goto("http://127.0.0.1:" + str(local_port))
            page.wait_for_function("document.querySelector('#entrance').onsubmit !== null")
            enter(page, code)
            click(page, "记忆导航")
            click(page, "写一份记忆")
            page.locator("[name=name]").fill("未提交的题名")
            page.locator("textarea[name=body]").fill("我听到过两次钟声。")
            click(page, "保存到本机")
            expect(page.locator(".memory-origin")).to_contain_text("本次来访")
            click(page, "记忆整理")
            for n in range(2):
                select = page.locator("#paper select[name=method]")
                expect(select).to_have_value("extract")
                select.select_option("model")
                page.locator(".summary-queue input").check()
                click(page, "预览整理")
                expect(page.locator("dialog")).to_contain_text("browser-model")
                expect(page.locator("dialog")).to_contain_text("127.0.0.1:" + str(server.server_port))
                expect(page.locator("dialog")).to_contain_text("模型请求 1 次")
                expect(page.locator("dialog")).to_contain_text("增加阅读开销")
                click(page, "确认本次整理")
                expect(page.locator("dialog")).to_be_visible()
                assert len(requests) == n
                page.locator("dialog input[type=checkbox]").check()
                click(page, "确认本次整理")
                if n == 0:
                    assert started.wait(4)
                    click(page, "停止整理")
                    assert aborted.wait(4)
                    expect(page.locator(".summary-queue .row")).to_have_count(1)
                    expect(page.locator(".summary-card")).to_have_count(0)
            expect(page.locator(".interpretation")).to_contain_text("模型提要 · 未核实")
            expect(page.locator(".interpretation")).to_contain_text("作者记录了两次钟声。")
            expect(page.locator(".interpretation img")).to_have_count(0)
            assert len(requests) == 2
            for body in requests:
                assert json.loads(body["messages"][1]["content"]) == {"state": "unreviewed", "原文": "我听到过两次钟声。"}
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            capture(page, "summary-model-mobile")
            click(page, "结束访问")
            expect(page.locator("#threshold")).to_be_visible()
        finally:
            if proc:
                stop(proc)
            server.shutdown()
            thread.join()


def main():
    with tempfile.TemporaryDirectory(prefix="oscilla-browser-") as work, sync_playwright() as engine:
        folder = Path(work)
        port = free_port()
        target = "http://127.0.0.1:" + str(port)
        public = start("dist/server.js", PORT=str(port), HOST="127.0.0.1", PUBLIC_URL=target,
                       DB_PATH=str(folder / "ocean.db"), SEED_DEMO="false", PEERS="", SYNC_INTERVAL_MS="0",
                       EMIT_COOLDOWN_SEC="0", NODE_ID="browser-lab")
        local = context = page = None
        try:
            local_port = free_port()
            url = "http://127.0.0.1:" + str(local_port)
            local, code = service(folder / "private", local_port, target)
            failures = []
            outside = []

            def fresh():
                nonlocal context, page
                context = engine.chromium.launch_persistent_context(str(folder / "profile"), headless=True,
                                                                    viewport={"width": 1440, "height": 900})
                page = context.pages[0]
                page.set_default_timeout(5500)
                page.on("pageerror", lambda error: failures.append(str(error)))
                page.on("request", lambda req: outside.append(req.url) if not req.url.startswith((url + "/", "blob:")) else None)
                page.goto(url)
                expect(page.locator("#entrance")).to_be_visible()
                page.wait_for_function("document.querySelector('#entrance').onsubmit !== null")

            fresh()
            assert not ocean(target)
            capture(page, "gate")
            page.set_viewport_size({"width": 390, "height": 844})
            capture(page, "gate-mobile")
            page.locator("#help").click()
            expect(page.locator("dialog")).to_contain_text("--explore")
            expect(page.locator("dialog")).to_contain_text("--revisit")
            assert page.locator("dialog").evaluate("e => e.scrollWidth <= e.clientWidth")
            click(page, "关闭窗口")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            page.set_viewport_size({"width": 1440, "height": 900})
            check_first_entry_retry(page, code)
            capture(page, "welcome")
            if os.getenv("M1_LIVE_VISIT") == "1":
                visit_model(page, local_port, "free")
            click(page, "写一封信")
            page.locator("input[name=name]").fill("北岸的雾")
            page.locator("textarea[name=body]").fill(MARKER + "\n" + PUBLIC)
            page.locator("textarea[name=question]").fill("能否加入同步对照？")
            click(page, "保存到本机")
            expect(page.locator("article.reading")).to_contain_text(MARKER)
            expect(page.locator("#paper")).not_to_contain_text("null")
            expect(page.get_by_role("button", name="对照上一版")).to_have_count(0)
            capture(page, "letter")
            click(page, "Agent 访问")
            expect(page.locator("dialog")).to_contain_text("自主选读")
            expect(page.locator("dialog")).to_contain_text("整个空间")
            expect(page.locator("select[name=role]")).to_have_value("read")
            click(page, "关闭窗口")
            assert not ocean(target)
            click(page, "结束访问")
            expect(page.locator("#threshold")).to_be_visible()
            expect(page.locator("body")).not_to_contain_text(MARKER)
            context.close()
            stop(local)
            local, second_code = service(folder / "private", local_port, target)
            assert code != second_code
            fresh()
            enter(page, second_code, False)
            click(page, "搜索")
            page.locator("input[type=search]").fill("北岸")
            click(page, "查找")
            page.get_by_text("北岸的雾", exact=True).click()
            expect(page.locator("article.reading")).to_contain_text(MARKER)
            click(page, "继续修订")
            page.locator("textarea[name=body]").fill(MARKER + "\n" + PUBLIC + "\n用同型号设备做对照。")
            page.locator("input[name=reason]").fill("排除设备差异")
            click(page, "保存新版本")
            expect(page.locator("article.reading")).to_contain_text("同型号")
            click(page, "对照上一版")
            expect(page.locator("#dialog-title")).to_have_text("对照上一版")
            expect(page.locator("dialog .appended")).to_have_text("用同型号设备做对照。")
            expect(page.locator("dialog details .reading")).not_to_be_visible()
            page.locator("dialog summary").click()
            expect(page.locator("dialog details .reading")).to_contain_text(MARKER)
            expect(page.locator("dialog details .reading")).not_to_contain_text("同型号")
            capture(page, "compare")
            click(page, "关闭窗口")
            expect(page.locator("dialog")).not_to_contain_text(MARKER)
            click(page, "版本历史")
            page.get_by_text("无修订说明", exact=True).click()
            expect(page.locator("article.reading")).not_to_contain_text("同型号")
            click(page, "回到当前版本")
            with page.expect_download() as download:
                click(page, "导出本篇")
            exported = json.loads(download.value.path().read_text(encoding="utf-8"))
            assert len(exported["versions"]) == 2 and len(exported["objects"]) == 1
            assert "visit_" not in str(exported) and second_code not in str(exported)
            if os.getenv("M1_LIVE_VISIT") == "1":
                assert not visit_model(page, local_port, "explore")
                for think in ([False, True] if os.getenv("M1_LIVE_THINK") == "1" else [False]):
                    before = page.locator("article.reading").inner_text()
                    revisited = visit_model(page, local_port, "revisit", think=think)
                    click(page, "刷新版本")
                    article = page.locator("article.reading")
                    if revisited:
                        expect(page.locator("#paper")).to_contain_text("本机模型选读后接续")
                        expect(article).not_to_have_text(before)
                    else:
                        expect(article).to_have_text(before)
                    expect(article).to_contain_text(MARKER)
                    expect(article).not_to_contain_text(re.compile(r"</?think>|reasoning_content", re.I))
                continued = visit_model(page, local_port, "continue")
                click(page, "刷新版本")
                if continued:
                    expect(page.locator("#paper")).to_contain_text("本机模型接续")
                expect(page.locator("article.reading")).to_contain_text(MARKER)
                assert not ocean(target)
            private_note = "PRIVATE-BASIS-649 <b>核对笔记</b>"
            click(page, "核对与标记")
            page.locator("dialog select[name=state]").select_option("disputed")
            page.locator("dialog textarea[name=note]").fill("暂缺原始记录")
            click(page, "保存标记")
            expect(page.locator("#paper .assessment")).to_contain_text("存疑")
            expect(page.get_by_role("button", name="选取公开摘录")).to_have_count(0)
            before = page.locator("article.reading").inner_text()
            assert visit_model(page, local_port, "revisit", fixture=True) == "suggested"
            click(page, "存疑作品")
            expect(page.locator("#paper")).to_contain_text("核查建议 1")
            expect(page.locator("#paper")).not_to_contain_text(PLAN)
            page.get_by_text("北岸的雾", exact=True).click()
            expect(page.locator("#paper .suggestions")).to_contain_text("核查建议")
            page.locator("#paper .suggestions summary").click()
            expect(page.locator(".suggestions")).to_contain_text(PLAN)
            expect(page.locator(".suggestions b")).to_have_count(0)
            expect(page.locator("article.reading")).to_have_text(before)
            capture(page, "suggestions")
            click(page, "带入修订草稿")
            expect(page.locator("textarea[name=body]")).to_have_value(before + "\n\n【未执行的核查建议】\n" + PLAN)
            page.once("dialog", lambda d: d.accept())
            click(page, "取消")
            expect(page.locator("article.reading")).to_have_text(before)
            if os.getenv("M1_LIVE_VISIT") == "1":
                result = visit_model(page, local_port, "revisit", think=True)
                assert result in (False, "suggested")
                click(page, "刷新版本")
                expect(page.locator("article.reading")).to_have_text(before)
            click(page, "对照上一版")
            expect(page.locator("dialog")).to_contain_text("正文未变")
            expect(page.locator("dialog")).to_contain_text("存疑")
            click(page, "关闭窗口")
            click(page, "核对与标记")
            page.locator("dialog select[name=state]").select_option("checked")
            paper = page.locator("dialog textarea[name=original]")
            paper.evaluate("""(el, quote) => {
                const start = el.value.indexOf(quote);
                el.setSelectionRange(start, start + quote.length);
            }""", PUBLIC)
            expect(page.locator("dialog textarea[name=quote]")).to_have_value(PUBLIC)
            capture(page, "assessment")
            page.locator("dialog textarea[name=note]").fill(private_note)
            page.locator("dialog input[type=checkbox]").check()
            click(page, "保存标记")
            expect(page.locator("#paper .assessment")).to_contain_text("仅原句已核对")
            page.locator("#paper .assessment summary").click()
            expect(page.locator("#paper .assessment")).to_contain_text(private_note)
            expect(page.locator("#paper .assessment b")).to_have_count(0)
            with page.expect_download() as download:
                click(page, "导出本篇")
            checked = download.value.path().read_text(encoding="utf-8")
            assert private_note not in checked and "暂缺原始记录" not in checked
            assert json.loads(checked)["suggestions"][0]["plan"] == PLAN
            expect(page.locator("#paper .suggestions")).to_have_count(0)
            click(page, "返回存疑作品")
            expect(page.locator("#paper")).to_contain_text("暂无存疑作品")
            click(page, "搜索")
            page.locator("input[type=search]").fill("北岸")
            click(page, "查找")
            page.get_by_text("北岸的雾", exact=True).click()
            click(page, "版本历史")
            expect(page.locator("dialog")).to_contain_text("核查建议")
            page.get_by_text("标为存疑，暂停发表", exact=True).click()
            expect(page.locator(".suggestions")).to_contain_text(PLAN)
            expect(page.get_by_role("button", name="带入修订草稿")).to_have_count(0)
            click(page, "回到当前版本")
            assert any(v["provenance"]["state"] == "checked" for v in json.loads(checked)["versions"])
            click(page, "选取公开摘录")
            page.locator("textarea[name=content]").fill(PUBLIC)
            click(page, "提交本地审核")
            expect(page.locator("#dialog-title")).to_have_text("发表审核")
            expect(page.locator("dialog")).to_contain_text("待审核")
            expect(page.locator("#activity")).to_contain_text("待审核 1")
            expect(page.locator("dialog")).not_to_contain_text(MARKER)
            expect(page.locator("dialog")).not_to_contain_text(private_note)
            expect(page.locator("dialog")).to_contain_text("已包含核对原句")
            capture(page, "review")
            assert not ocean(target)
            page.locator("dialog input[type=checkbox]").check()
            click(page, "批准这一次公开发送")
            expect(page.locator("dialog")).to_contain_text("已确认公开")
            expect(page.locator("#activity")).to_contain_text("待审核 0")
            records = ocean(target)
            assert len(records) == 1 and records[0]["content"] == PUBLIC and MARKER not in str(records)
            assert PLAN not in str(records) and private_note not in str(records) and "provenance" not in str(records)
            click(page, "关闭窗口")
            click(page, "结束访问")
            enter(page, second_code)
            click(page, "引用公开痕迹")
            page.locator("input[name=trace_id]").fill(records[0]["id"])
            click(page, "读取并选定")
            if os.getenv("M1_LIVE_VISIT") == "1":
                expect(page.get_by_role("button", name="创建独立分支")).to_be_visible()
                click(page, "关闭窗口")
                if visit_model(page, local_port, "fork"):
                    click(page, "创作")
                    page.get_by_text(re.compile("^公开续作 ")).click()
                    expect(page.locator("#paper")).to_contain_text(records[0]["id"])
                    expect(page.locator("article.reading")).not_to_contain_text(MARKER)
                    click(page, "欢迎信")
                click(page, "引用公开痕迹")
            click(page, "创建独立分支")
            page.locator("input[name=name]").fill("对照站")
            page.locator("textarea[name=body]").fill("同一时段可在两个站点交叉校准。")
            click(page, "保存到本机")
            expect(page.locator("#paper")).to_contain_text(records[0]["id"])
            click(page, "核对公开来源")
            expect(page.locator("dialog")).to_contain_text(PUBLIC)
            click(page, "关闭窗口")
            page.set_viewport_size({"width": 390, "height": 844})
            expect(page.locator("#paper")).not_to_contain_text("null")
            assert page.locator("#folders").evaluate("el => el.scrollWidth <= el.clientWidth")
            capture(page, "branch-mobile")
            click(page, "核对与标记")
            page.locator("dialog select[name=state]").select_option("fiction")
            expect(page.locator("dialog textarea[name=quote]")).to_be_hidden()
            assert page.locator("dialog").evaluate("e => e.scrollWidth <= e.clientWidth")
            capture(page, "assessment-mobile")
            click(page, "保存标记")
            expect(page.locator("#paper .assessment")).to_contain_text("虚构")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            click(page, "继续修订")
            changed = "先交换两台仪器，再比较结果。<b>校对</b>"
            page.locator("textarea[name=body]").fill(changed)
            page.locator("textarea[name=question]").fill("结论是否随设备改变？")
            click(page, "保存新版本")
            click(page, "对照上一版")
            expect(page.locator("#paper .assessment")).to_contain_text("沿用")
            expect(page.locator("dialog .appended")).to_have_count(0)
            expect(page.locator("dialog .reading").last).to_have_text(changed)
            expect(page.locator("dialog")).to_contain_text("交叉校准")
            expect(page.locator("dialog")).to_contain_text("结论是否随设备改变")
            expect(page.locator("dialog b")).to_have_count(0)
            assert page.locator("dialog").evaluate("e => e.scrollWidth <= e.clientWidth")
            capture(page, "compare-mobile")
            click(page, "关闭窗口")
            click(page, "继续修订")
            page.locator("textarea[name=question]").fill("")
            page.locator("textarea[name=tags]").fill("归档")
            click(page, "保存新版本")
            click(page, "对照上一版")
            expect(page.locator("dialog")).to_contain_text("正文未变")
            expect(page.locator("dialog")).to_contain_text("结论是否随设备改变")
            expect(page.locator("dialog")).to_contain_text("归档")
            click(page, "关闭窗口")
            click(page, "删除作品")
            page.locator("dialog input[type=checkbox]").check()
            click(page, "确认删除")
            expect(page.locator("dialog")).not_to_be_visible()
            check_pending_save(page)
            check_pending_assessment(page)
            check_history(page)
            check_metadata(page)
            check_newlines(page)
            check_memory_relay(page)
            check_summaries(page)
            click(page, "空间设置")
            page.locator("input[name=confirm]").fill("潮汐手记")
            page.locator("dialog input[type=checkbox]").check()
            click(page, "永久关闭空间")
            expect(page.locator("#threshold")).to_be_visible()
            expect(page.locator("#space-list option")).to_have_count(1)
            stop(local)
            local = None
            local_port = free_port()
            url = "http://127.0.0.1:" + str(local_port)
            check_model_summary(page, folder, target, local_port)
            assert len(ocean(target)) == 1
            assert not failures, failures
            assert not outside, outside
            print("PASS: restart, return, edit, compare, mark, approval, fork, relay, Markdown, erasure, summaries, model consent, cancellation and retry. No outside requests.")
        except Exception:
            if page and not page.is_closed():
                capture(page, "failure")
            raise
        finally:
            if context:
                context.close()
            if local:
                stop(local)
            stop(public)


if __name__ == "__main__":
    main()
