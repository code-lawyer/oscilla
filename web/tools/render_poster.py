"""Refresh the static aperture with the actual renderer. Requires Playwright Chromium."""
import base64
from pathlib import Path

from playwright.sync_api import sync_playwright

WEB = Path(__file__).resolve().parents[1]
with sync_playwright() as runtime:
    browser = runtime.chromium.launch()
    page = browser.new_page(viewport={"width": 1440, "height": 900}, reduced_motion="reduce")
    page.set_content("""
        <style>
          body { margin:0 }
          canvas { position:fixed; width:100%; height:100% }
          .words { position:absolute; left:120px; top:166px; width:576px; height:528px }
          .signature { position:absolute; top:425px }
          .display { position:absolute; left:696px; top:146px; width:624px; height:568px }
        </style>
        <canvas id="field"></canvas><header></header>
        <div class="words"><span class="signature">— 一些人类</span></div>
        <div class="display"><div class="still"></div></div>
        <button id="motion"></button><button id="replay"></button>
    """)
    page.add_script_tag(type="module", content=(WEB / "public/particles.js").read_text("utf8"))
    page.wait_for_selector(".still[hidden]", state="attached", timeout=5000)
    data = page.evaluate("""() => {
      const {x, y, width, height} = document.querySelector('.display').getBoundingClientRect();
      const poster = document.createElement('canvas');
      poster.width = width;
      poster.height = height;
      const ctx = poster.getContext('2d');
      ctx.drawImage(document.querySelector('#field'), -x, -y);
      return poster.toDataURL().split(',')[1];
    }""")
    (WEB / "site/portrait.png").write_bytes(base64.b64decode(data))
    browser.close()
