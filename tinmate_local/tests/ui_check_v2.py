"""听写 / 整段复盘 界面验证（Edge + 模拟麦克风）。"""
from __future__ import annotations

import json

from playwright.sync_api import sync_playwright

URL = "http://127.0.0.1:5062/"
RESULT = {}
ERRORS = []


def note(name, ok, detail):
    RESULT[name] = {"ok": bool(ok), "detail": detail}


with sync_playwright() as p:
    browser = p.chromium.launch(
        channel="msedge",
        headless=True,
        args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
    )
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    page.on("pageerror", lambda e: ERRORS.append(f"pageerror: {e}"))
    page.on("console", lambda m: ERRORS.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)
    page.on("requestfailed", lambda r: ERRORS.append(f"requestfailed: {r.url} {r.failure}"))

    page.goto(URL)
    page.wait_for_timeout(700)
    page.locator(".nav-item[data-nav=library]").click()
    page.wait_for_timeout(500)
    page.locator('#libGrid .lesson-card[data-open="demo01"]').first.click()
    page.wait_for_timeout(900)

    note("five_steps", page.locator("#steps .step").count() == 5,
         f"steps={page.locator('#steps .step').count()}")

    page.locator('#steps .step[data-step="3"]').click()
    page.wait_for_timeout(600)
    blanks = page.locator("#dictLine .dict-blank")
    note("dict_panel", page.locator("#dictPanel").is_visible() and blanks.count() >= 1,
         f"panel={page.locator('#dictPanel').is_visible()} blanks={blanks.count()}")
    note("dict_hides_subtitles", page.locator("#cueList").is_hidden(),
         f"nowBadge={page.locator('#nowBadge').inner_text()}")

    words = []
    for i in range(blanks.count()):
        word = blanks.nth(i).get_attribute("data-word")
        words.append(word)
        blanks.nth(i).fill(word)
    page.locator("#dictSubmit").click()
    page.wait_for_timeout(1200)
    tip = page.locator("#dictFeedback .fb-tip").inner_text() if page.locator("#dictFeedback .fb-tip").count() else ""
    note("dict_submit", "100 分" in tip, tip)
    note("dict_next_enabled", page.locator("#dictNext").is_enabled(),
         f"next={page.locator('#dictNext').is_enabled()}")

    page.locator("#dictNext").click()
    page.wait_for_timeout(400)
    note("dict_next", page.locator("#dictIndex").inner_text().startswith("第 2 / 8"),
         page.locator("#dictIndex").inner_text())

    page.locator('#dictModes [data-mode="full"]').click()
    page.wait_for_timeout(400)
    note("dict_full_mode", page.locator("#dictFullWrap").is_visible()
         and "整句输入" in page.locator("#dictLine").inner_text(),
         page.locator("#dictLine").inner_text())
    page.screenshot(path="ui_dictation.png")

    page.locator('#steps .step[data-step="4"]').click()
    page.wait_for_timeout(500)
    note("review_panel", page.locator("#reviewPanel").is_visible() and page.locator("#rvRecord").is_enabled(),
         f"visible={page.locator('#reviewPanel').is_visible()}")

    page.locator("#rvRecord").click()
    page.wait_for_timeout(300)
    note("countdown", page.locator("#countdown").is_visible(), "countdown visible")
    page.screenshot(path="ui_countdown.png")
    page.wait_for_timeout(3000)
    timer = page.locator("#reviewTimer").inner_text()
    note("review_recording", "0:0" in timer and page.locator("#reviewTimer").evaluate("el => el.classList.contains('recording')"),
         timer)

    page.wait_for_timeout(2500)
    page.locator("#rvRecord").click()
    waited = 0
    while waited < 40:
        page.wait_for_timeout(1000)
        waited += 1
        text = page.locator("#reviewResult").inner_text()
        if "正在本地识别" not in text and (("分" in text) or ("失败" in text)):
            break
    result = page.locator("#reviewResult").inner_text()
    note("review_result", ("整段覆盖率" in result) or ("评分失败" in result), result[:200].replace("\n", " / "))
    note("review_play_mine", page.locator("#rvPlayMine").is_enabled(),
         f"enabled={page.locator('#rvPlayMine').is_enabled()}")
    page.screenshot(path="ui_review.png")

    note("best_line", "最佳跟读" in page.locator("#studyMeta").inner_text() or "听写" in page.locator("#studyMeta").inner_text(),
         page.locator("#studyMeta").inner_text())

    relevant = [e for e in ERRORS if "/@vite/client" not in e]
    print(json.dumps({"result": RESULT, "errors": relevant}, ensure_ascii=False, indent=2))
    browser.close()
