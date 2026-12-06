"""Playwright 界面验证（使用本机 Edge）。"""
from __future__ import annotations

import json
import time

from playwright.sync_api import sync_playwright

URL = "http://127.0.0.1:5062/"
RESULT = {}
ERRORS = []


def note(name, ok, detail):
    RESULT[name] = {"ok": bool(ok), "detail": detail}


with sync_playwright() as p:
    browser = p.chromium.launch(channel="msedge", headless=True)
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    page.on("pageerror", lambda e: ERRORS.append(f"pageerror: {e}"))
    page.on("console", lambda m: ERRORS.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)
    page.on("requestfailed", lambda r: ERRORS.append(f"requestfailed: {r.url} {r.failure}"))

    page.goto(URL)
    page.wait_for_timeout(800)
    page.screenshot(path="ui_home.png", full_page=True)
    note("home", page.locator(".lesson-card").count() >= 4, f"cards={page.locator('.lesson-card').count()}")
    cont_text = page.locator("#homeContinue").inner_text()
    note("home_continue_text", "NaN" not in cont_text, cont_text.replace("\n", " / "))

    page.locator(".nav-item[data-nav=library]").click()
    page.wait_for_timeout(500)
    page.fill("#libSearch", "面试")
    page.wait_for_timeout(600)
    note("library_search", page.locator("#libGrid .lesson-card").count() == 1,
         f"count={page.locator('#libGrid .lesson-card').count()}")
    page.fill("#libSearch", "")
    page.wait_for_timeout(600)
    page.screenshot(path="ui_library.png", full_page=True)

    page.locator('#libGrid .lesson-card[data-open="demo01"]').first.click()
    page.wait_for_timeout(900)
    page.screenshot(path="ui_study.png")
    note("lesson_info", page.locator("#infoKeywords .kw").count() >= 3,
         f"keywords={page.locator('#infoKeywords .kw').count()}")

    rects = page.evaluate(
        """() => {
        const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect();
          return {x: b.x, y: b.y, w: b.width, h: b.height}; };
        return {play: r('#btnPlay'), cue: r('#cueList'), controls: r('.controls')};
    }"""
    )
    overlap = False
    if rects["play"] and rects["cue"]:
        a, b = rects["play"], rects["cue"]
        overlap = not (a["x"] + a["w"] < b["x"] or b["x"] + b["w"] < a["x"]
                       or a["y"] + a["h"] < b["y"] or b["y"] + b["h"] < a["y"])
    note("layout_overlap", not overlap, json.dumps(rects, ensure_ascii=False))

    audio_state = page.evaluate(
        """() => { const a = document.querySelector('#audio');
        return {readyState: a.readyState, networkState: a.networkState, error: a.error && a.error.code,
                duration: a.duration, src: a.currentSrc}; }"""
    )
    note("audio_loaded", audio_state["readyState"] >= 1 and not audio_state["error"], json.dumps(audio_state))

    page.locator("#btnPlay").scroll_into_view_if_needed()
    page.locator("#btnPlay").click()
    page.wait_for_timeout(4000)
    play_state = page.evaluate(
        """() => { const a = document.querySelector('#audio');
        return {t: a.currentTime, paused: a.paused, btn: document.querySelector('#btnPlay').textContent.trim(),
                active: Array.from(document.querySelectorAll('#cueList .cue')).findIndex(e => e.classList.contains('active')),
                timeLabel: document.querySelector('#curTime').textContent}; }"""
    )
    page.screenshot(path="ui_playing.png")
    note("play_4s", play_state["t"] > 2 and not play_state["paused"],
         json.dumps(play_state, ensure_ascii=False))

    page.locator("#btnPlay").click()
    page.wait_for_timeout(400)
    note("pause", page.locator("#btnPlay").inner_text().strip() == "▶", page.locator("#btnPlay").inner_text())

    cue_data = page.evaluate(
        """() => { const cues = document.querySelectorAll('#cueList .cue');
        const c = cues[3]; if (!c) return null; return {idx: c.dataset.idx}; }"""
    )
    page.locator('#cueList .cue[data-idx="3"]').click()
    page.wait_for_timeout(1200)
    jump = page.evaluate(
        """() => ({t: document.querySelector('#audio').currentTime,
                  en: document.querySelector('#nowEn').textContent,
                  active: Array.from(document.querySelectorAll('#cueList .cue')).findIndex(e => e.classList.contains('active')),})"""
    )
    note("cue_jump", jump["active"] == 3 and jump["t"] > 0, json.dumps(jump, ensure_ascii=False))

    page.locator("#btnSpeed").click()
    page.locator("#btnSub").click()
    page.locator("#btnLoopCue").click()
    page.locator("#btnAB").click()
    page.locator("#btnAB").click()
    page.locator("#btnSleep").click()
    page.wait_for_timeout(300)
    ctrls = page.evaluate(
        """() => ({speed: document.querySelector('#btnSpeed').textContent,
                  sub: document.querySelector('#btnSub').textContent,
                  loopCue: document.querySelector('#btnLoopCue').className,
                  ab: document.querySelector('#btnAB').textContent,
                  sleep: document.querySelector('#btnSleep').textContent,
                  loopHint: document.querySelector('#loopHint').textContent})"""
    )
    note("controls", ctrls["speed"] != "1.0x" and ctrls["sub"] == "仅英文", json.dumps(ctrls, ensure_ascii=False))
    page.locator("#btnLoopCue").click()
    page.locator("#btnAB").click()
    page.locator("#btnSleep").click()

    page.locator('#steps .step[data-step="2"]').click()
    page.wait_for_timeout(300)
    note("step_shadow", page.locator("#shadowPanel").is_visible(), "shadow panel visible")
    page.locator("#btnPlayCue").click()
    page.wait_for_timeout(600)
    note("replay_cue", page.evaluate("document.querySelector('#audio').currentTime") > 0,
         str(page.evaluate("document.querySelector('#audio').currentTime")))
    page.screenshot(path="ui_shadow.png")

    page.locator("#studyEdit").click()
    page.wait_for_timeout(400)
    count = page.locator(".cue-edit").count()
    note("editor", count == 8, f"cue-edit={count}")
    page.screenshot(path="ui_editor.png")
    page.locator("#edCancel").click()

    page.locator("#studyBack").click()
    page.wait_for_timeout(500)
    page.locator(".nav-item[data-nav=vocab]").click()
    page.wait_for_timeout(500)
    note("vocab_empty", page.locator("#vocabEmpty").is_visible(), "empty state")

    page.locator(".nav-item[data-nav=stats]").click()
    page.wait_for_timeout(600)
    bars = page.locator("#barChart .bar").count()
    cells = page.locator("#heatmap .hm-cell").count()
    page.screenshot(path="ui_stats.png", full_page=True)
    note("stats", bars == 14 and cells == 70, f"bars={bars} cells={cells}")

    page.locator(".nav-item[data-nav=settings]").click()
    page.wait_for_timeout(600)
    pill = page.locator("#asrPill").inner_text()
    page.screenshot(path="ui_settings.png", full_page=True)
    note("settings_asr", "可用" in pill, pill)

    page.locator('#themeDots .dot[data-theme="dark"]').click()
    page.wait_for_timeout(400)
    page.screenshot(path="ui_dark.png", full_page=True)
    note("theme_dark", page.evaluate("document.documentElement.dataset.theme") == "dark",
         page.evaluate("document.documentElement.dataset.theme"))
    page.locator('#themeDots .dot[data-theme="warm"]').click()
    page.wait_for_timeout(400)
    page.screenshot(path="ui_warm.png", full_page=True)
    page.locator('#themeDots .dot[data-theme="light"]').click()

    relevant = [e for e in ERRORS if "/@vite/client" not in e]
    print(json.dumps({"result": RESULT, "errors": relevant}, ensure_ascii=False, indent=2))
    browser.close()
