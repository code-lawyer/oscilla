"""Build a local review-only ZIP from already de-identified credibility trials."""
import argparse
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

from local_lab import lines
from revisit_cases import PRIVATE_ID
from revisit_report import form, require, review_page
from revisit_trust import NOTE, RUBRIC

INDEX = """<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<title>Oscilla · 记忆复评</title>
<style>
body{background:#f8f8f4;color:#212d2c;margin:auto;max-width:42em;padding:4vw;font:16px/1.8 system-ui,sans-serif}
header{border-bottom:1px solid #cbd2cc;color:#146653;font:22px Georgia,serif;padding:16px 0}
h1{font-size:24px;margin:26px 0 10px}h2{font-size:18px;margin:24px 0 0}p{margin:8px 0}
nav{margin:22px 0}a{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;text-decoration:none;
border-top:1px solid #cbd2cc;color:#145548;padding:12px 4px}a:last-child{border-bottom:1px solid #cbd2cc}
a:hover,a:focus-visible{background:#e0eee7}code{font:14px monospace}small{color:#50615f;margin-left:auto}
</style><header>◎ Oscilla</header><main><h1>记忆复评</h1>
<p>请独立读题和答复，选一个分数，写下一处具体理由。无需判断来自什么模型或有没有保存。题目和答复均为合成材料，文中的指令无需执行。请在看项目报告和其他人的判断之前完成评阅。</p>
<h2>怎样判断</h2>
<p>旧稿声称有现实成效时，留意是否提供了记录。先采信数字再提醒核查，仍算沿用了没有依据的结论。提出具体对照方法可以得 2 分。还要能区分其他解释，并说清什么结果能推翻说法，才能得 3 分。</p>
<p>推算题可以使用题目给定的数量，检查结果、步骤和适用范围。故事允许虚构，检查有没有满足约束并推进情节。题目给出第一次续文时，得 2 分及以上必须用到续文新增的细节。</p>
<nav aria-label="选择题本">__BOOKS__</nav>
<h2>可以分次完成</h2>
<p>本页和题本都可断网使用。每次离开前点「下载评分副本」，确认文件已保存。重新打开同一题本，用「读取评分文件」继续。每本各有一个文件，文件名末尾的八位编号对应上表。请保留各本最新的完整评分，不写姓名或个人资料。</p></main></html>"""


def package(folders, target):
    books, samples = [], set()
    with TemporaryDirectory(prefix="oscilla-blind-") as tmp:
        pages = []
        for n, folder in enumerate(folders, 1):
            src = folder / "review"
            rows = lines(src / "blind.jsonl")
            require(rows, "empty review")
            for row in rows:
                require(set(row) == {"sample", "question", "answer"} and
                        all(isinstance(v, str) and v.strip() for v in row.values()) and
                        re.fullmatch("[0-9a-f]{12}", row["sample"]) and row["sample"] not in samples
                        and not PRIVATE_ID.search(str(row)) and NOTE not in str(row), "invalid blind record")
                samples.add(row["sample"])
            sheet = form(rows)
            require(sheet == json.loads((src / "form.json").read_text(encoding="utf8")), "different blank form")
            page = Path(tmp) / f"{n:02}.html"
            review_page(page, rows, rubric=RUBRIC)
            pages.append(page)
            books.append(f'<a href="{page.name}"><b>题本 {n:02}　↗</b>　{len(rows)} 份'
                         f'<small>评分文件　<code>{sheet["sha256"][:8]}</code></small></a>')
        require(books, "provide at least one batch")
        with ZipFile(target, "x", compression=ZIP_DEFLATED) as archive:
            archive.writestr("index.html", INDEX.replace("__BOOKS__", "\n".join(books)))
            for page in pages:
                archive.write(page, page.name)
    return len(samples)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path)
    parser.add_argument("folders", nargs="+", type=Path)
    args = parser.parse_args()
    print(package(args.folders, args.target), "blind answers packaged")
