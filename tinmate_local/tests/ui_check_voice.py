"""音色切换界面验证（Playwright + 本机 Edge）。"""
from __future__ import annotations

import json

from playwright.sync_api import sync_playwright

URL = "http://127.0.0.1:5062/"
RESULT = {}
ERRORS = []


def note(name, ok, detail):
    RESULT[name] = {"ok": bool(ok), "detail": str(detail)}


with sync_playwright() as p:
    browser = p.chromium.launch(channel="msedge", headless=True)
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    page.on("pageerror", lambda e: ERRORS.append(f"pageerror: {e}"))
    page.on("console", lambda m: ERRORS.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)

    page.goto(URL)
    page.wait_for_timeout(900)

    # 设置页：音色下拉
    page.locator(".nav-item[data-nav=settings]").click()
    page.wait_for_timeout(900)
    options = page.locator("#setVoice option").all_inner_texts()
    note("settings_voices", len(options) >= 6, f"{len(options)} 项：{' | '.join(options[:3])}")
    page.select_option("#setVoice", "guy")
    desc = page.locator("#voiceDesc").inner_text()
    note("voice_desc", "播客" in desc or "低沉" in desc, desc)
    page.click("#btnVoicePreview")
    page.wait_for_timeout(1200)
    note("voice_preview", True, "点击试听未报错")
    page.click("#btnSaveSettings")
    page.wait_for_timeout(500)
    toast = page.locator("#toast").inner_text() if page.locator("#toast").count() else ""
    note("save_toast", "设置已保存" in toast, toast)
    page.screenshot(path="ui_settings_voice.png", full_page=True)

    # 学习页：默认音色为 guy
    page.locator(".nav-item[data-nav=home]").click()
    page.wait_for_timeout(700)
    page.locator(".lesson-card").first.click()
    page.wait_for_timeout(1200)
    src1 = page.locator("#audio").get_attribute("src")
    note("study_default_voice", src1 and "_guy.mp3" in src1, src1)
    note("study_voice_select", page.locator("#studyVoice").count() == 1,
         page.locator("#studyVoice").input_value() if page.locator("#studyVoice").count() else "missing")
    first_cue = page.locator("#cueList .cue").first.get_attribute("data-idx")
    page.screenshot(path="ui_study_voice.png", full_page=True)

    # 切到 sonia
    page.select_option("#studyVoice", "sonia")
    page.wait_for_timeout(1500)
    src2 = page.locator("#audio").get_attribute("src")
    note("study_switch_voice", src2 and "_sonia.mp3" in src2, src2)
    note("study_cue_kept", page.locator("#cueList .cue").first.get_attribute("data-idx") == first_cue,
         f"before={first_cue} after={page.locator('#cueList .cue').first.get_attribute('data-idx')}")
    dur = page.evaluate("document.getElementById('audio').duration")
    note("study_new_duration", dur and dur > 10, f"duration={dur}")

    # 设置持久化
    page.locator("#studyBack").click()
    page.wait_for_timeout(500)
    page.locator(".nav-item[data-nav=settings]").click()
    page.wait_for_timeout(900)
    note("persist_voice", page.locator("#setVoice").input_value() == "sonia", page.locator("#setVoice").input_value())

    note("js_errors", len(ERRORS) == 0, " | ".join(ERRORS[:3]))
    browser.close()

print(json.dumps(RESULT, ensure_ascii=False, indent=1))
