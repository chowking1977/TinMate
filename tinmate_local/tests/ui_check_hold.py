"""单句播放（播完停住）界面验证。"""
from __future__ import annotations

import json
import os

from playwright.sync_api import sync_playwright

URL = f"http://127.0.0.1:{os.environ.get('UI_PORT', '5065')}/"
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
    page.locator(".lesson-card").first.click()
    page.wait_for_timeout(1200)

    # 进入课程默认精听 → 单句停
    note("intro_mode_label", page.locator("#btnHold").inner_text().strip() == "单句停",
         page.locator("#btnHold").inner_text())

    # 盲听阶段自动连播
    page.locator('#steps .step[data-step="0"]').click()
    page.wait_for_timeout(500)
    note("blind_mode_label", page.locator("#btnHold").inner_text().strip() == "连播",
         page.locator("#btnHold").inner_text())

    # 跟读阶段自动切成单句停
    page.locator('#steps .step[data-step="2"]').click()
    page.wait_for_timeout(500)
    note("shadow_mode_label", page.locator("#btnHold").inner_text().strip() == "单句停",
         page.locator("#btnHold").inner_text())

    # 加速播放便于测试
    page.evaluate("document.getElementById('audio').playbackRate = 4")

    # 点第 2 句（idx=1），应播完自动暂停
    page.locator('#cueList .cue[data-idx="1"]').click()
    page.wait_for_timeout(2600)
    state = page.evaluate("""() => {
        const a = document.getElementById('audio');
        return {paused: a.paused, t: a.currentTime, idx: Study.idx,
                cueEnd: Study.cues[1].end, playing: Study.playing,
                hint: document.getElementById('loopHint').textContent};
    }""")
    note("single_pause", state["paused"] and not state["playing"],
         f"paused={state['paused']} playing={state['playing']}")
    note("hold_at_end", abs(state["t"] - state["cueEnd"]) < 0.06,
         f"t={round(state['t'],2)} end={round(state['cueEnd'],2)}")
    note("hold_idx", state["idx"] == 1, f"idx={state['idx']}")
    note("hold_hint", "停在句尾" in state["hint"], state["hint"])

    # 再按播放：从这句开头重听
    page.click("#btnPlay")
    page.wait_for_timeout(600)
    replay = page.evaluate("""() => {
        const a = document.getElementById('audio');
        return {t: a.currentTime, start: Study.cues[1].start, end: Study.cues[1].end, paused: a.paused};
    }""")
    note("replay_same_cue", not replay["paused"] and replay["t"] < replay["end"] - 0.3
         and replay["t"] > replay["start"] + 0.5,
         f"t={round(replay['t'],2)} start={round(replay['start'],2)} end={round(replay['end'],2)}")

    # 切成连播：播完不停，继续往后
    page.wait_for_timeout(1600)
    page.click("#btnHold")
    page.wait_for_timeout(300)
    note("continue_mode_label", page.locator("#btnHold").inner_text().strip() == "连播",
         page.locator("#btnHold").inner_text())
    page.locator('#cueList .cue[data-idx="0"]').click()
    page.wait_for_timeout(2600)
    cont = page.evaluate("""() => {
        const a = document.getElementById('audio');
        return {paused: a.paused, t: a.currentTime, idx: Study.idx, end: Study.cues[0].end};
    }""")
    note("continue_plays_on", not cont["paused"] and cont["t"] > cont["end"] + 0.3,
         f"paused={cont['paused']} t={round(cont['t'],2)} end={round(cont['end'],2)}")

    # 听写阶段也停
    page.click("#btnHold")
    page.locator('#steps .step[data-step="3"]').click()
    page.wait_for_timeout(600)
    note("dict_mode_label", page.locator("#btnHold").inner_text().strip() == "单句停",
         page.locator("#btnHold").inner_text())
    page.click("#btnPlay")
    page.wait_for_timeout(2600)
    dct = page.evaluate("""() => {
        const a = document.getElementById('audio');
        return {paused: a.paused, idx: Study.idx};
    }""")
    note("dict_pause", dct["paused"], f"paused={dct['paused']} idx={dct['idx']}")

    note("js_errors", len(ERRORS) == 0, " | ".join(ERRORS[:3]))
    browser.close()

print(json.dumps(RESULT, ensure_ascii=False, indent=1))
