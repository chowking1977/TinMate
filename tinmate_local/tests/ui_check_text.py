"""文字生成课程界面验证：粘贴文字 → 生成 → 自动打开可播放课程。"""
from __future__ import annotations

import json
import os

from playwright.sync_api import sync_playwright

URL = f"http://127.0.0.1:{os.environ.get('UI_PORT', '5067')}/"
RESULT = {}
ERRORS = []

TEXT = (
    "The morning is quiet. | 清晨很安静。\n"
    "I open the window and breathe the fresh air.\n"
    "Today will be a good day!"
)


def note(name, ok, detail):
    RESULT[name] = {"ok": bool(ok), "detail": str(detail)}


with sync_playwright() as p:
    browser = p.chromium.launch(channel="msedge", headless=True)
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    page.on("pageerror", lambda e: ERRORS.append(f"pageerror: {e}"))
    page.on("console", lambda m: ERRORS.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)

    page.goto(URL)
    page.wait_for_timeout(800)
    page.locator('.nav-item[data-nav="library"]').click()
    page.wait_for_timeout(400)
    page.click("#btnTextImport")
    page.wait_for_timeout(300)

    note("modal_title", page.locator("#modalBox h2").inner_text().strip() == "文字生成课程",
         page.locator("#modalBox h2").inner_text())
    note("voice_options", page.locator("#docVoice option").count() >= 4,
         f"options={page.locator('#docVoice option').count()}")

    page.fill("#docText", TEXT)
    page.fill("#docTitle", "我的文字课")
    page.select_option("#docVoice", "aria")
    page.click("#docSubmit")
    page.wait_for_timeout(600)

    page.wait_for_selector("#jobBar", state="visible", timeout=15000)
    note("job_modal", "正在生成" in page.locator("#modalBox h2").inner_text(),
         page.locator("#modalBox h2").inner_text())

    page.wait_for_selector("#study:not([hidden])", timeout=150000)
    page.wait_for_timeout(800)
    state = page.evaluate("""() => {
        const a = document.getElementById('audio');
        return {title: Study.lesson && Study.lesson.title,
                cues: Study.cues.map(c => ({en: c.en, zh: c.zh, start: c.start, end: c.end})),
                src: a.getAttribute('src'), ready: a.readyState,
                duration: Study.lesson && Study.lesson.duration,
                modalOpen: !document.getElementById('modalMask').hidden};
    }""")
    note("opened_course", state["title"] == "我的文字课", state["title"])
    note("cue_count", len(state["cues"]) == 3, f"count={len(state['cues'])}")
    note("bilingual", state["cues"][0]["zh"] == "清晨很安静。", state["cues"][0]["zh"])
    note("timeline", state["cues"][2]["start"] > state["cues"][1]["end"] > state["cues"][0]["end"] > 0,
         json.dumps([c["start"] for c in state["cues"]]))
    note("audio_url", "_aria.mp3" in (state["src"] or ""), state["src"])
    note("audio_ready", state["ready"] >= 1, f"readyState={state['ready']}")
    note("job_modal_closed", not state["modalOpen"], f"hidden={not state['modalOpen']}")
    note("duration", state["duration"] > 2, f"duration={state['duration']}")

    # 播放当前句，验证单句停仍然生效
    page.click("#btnPlay")
    page.wait_for_timeout(2500)
    playback = page.evaluate("""() => {
        const a = document.getElementById('audio');
        return {paused: a.paused, t: a.currentTime};
    }""")
    note("playable", playback["t"] > 0, f"t={round(playback['t'],2)} paused={playback['paused']}")

    note("js_errors", len(ERRORS) == 0, " | ".join(ERRORS[:3]))
    browser.close()

print(json.dumps(RESULT, ensure_ascii=False, indent=1))
