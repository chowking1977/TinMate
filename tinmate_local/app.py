"""听伴本地版 · TingMate Local —— 离线英语精听桌面程序（Flask 本地服务）。"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import tempfile
import threading
import time
import uuid
import webbrowser
import zipfile
from datetime import date, datetime, timedelta
from pathlib import Path

from flask import Flask, abort, jsonify, request, send_file, send_from_directory

from core import asr, media, textcourse
from core.store import Store
from core.subtitles import parse_subtitle, to_srt
from core import dictionary
from core.voices import DEFAULT_VOICE, VOICE_MAP, VOICES, is_voice

FROZEN = getattr(sys, "frozen", False)
BASE_DIR = Path(sys.executable).resolve().parent if FROZEN else Path(__file__).resolve().parent
RES_DIR = Path(getattr(sys, "_MEIPASS", BASE_DIR))
DATA_DIR = Path(os.environ.get("TINGMATE_DATA") or (BASE_DIR / "data"))
MEDIA_DIR = DATA_DIR / "media"
DEMO_DIR = RES_DIR / "demo_data"
DB_PATH = DATA_DIR / "app.db"

AUDIO_EXT = {".mp3", ".wav", ".m4a", ".ogg", ".oga", ".flac", ".aac", ".webm", ".mp4", ".wma"}
SUB_EXT = {".srt", ".lrc", ".txt"}
MAX_UPLOAD = 300 * 1024 * 1024

app = Flask(__name__, static_folder=str(RES_DIR / "static"), template_folder=str(RES_DIR / "templates"))
app.config["MAX_CONTENT_LENGTH"] = MAX_UPLOAD
app.config["JSON_AS_ASCII"] = False
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0

DATA_DIR.mkdir(parents=True, exist_ok=True)
MEDIA_DIR.mkdir(parents=True, exist_ok=True)
store = Store(DB_PATH)

JOBS: dict[str, dict] = {}
JOBS_LOCK = threading.Lock()


# ---------------------------------------------------------------- 基础工具
def now_id(prefix: str = "l") -> str:
    return f"{prefix}{uuid.uuid4().hex[:10]}"


def read_text_file(path: Path) -> str:
    for enc in ("utf-8-sig", "utf-8", "gbk"):
        try:
            return path.read_text(encoding=enc)
        except (UnicodeDecodeError, LookupError):
            continue
    return path.read_text(encoding="utf-8", errors="ignore")


def day_str(ts: float | None = None) -> str:
    return time.strftime("%Y-%m-%d", time.localtime(ts if ts else time.time()))


def safe_int(value, default: int = 0) -> int:
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return default


def compute_streak(days: dict[str, float]) -> tuple[int, int]:
    active = {d for d, s in days.items() if s >= 60}
    cursor = date.today()
    if cursor.isoformat() not in active:
        cursor -= timedelta(days=1)
    streak = 0
    while cursor.isoformat() in active:
        streak += 1
        cursor -= timedelta(days=1)
    best = 0
    run = 0
    prev = None
    for d in sorted(active):
        cur = date.fromisoformat(d)
        run = run + 1 if prev and (cur - prev).days == 1 else 1
        best = max(best, run)
        prev = cur
    return streak, best


def lesson_card(lesson: dict) -> dict:
    return {
        "id": lesson["id"], "title": lesson["title"], "series": lesson.get("series", ""),
        "level": lesson.get("level", ""), "cover": lesson.get("cover", ""), "intro": lesson.get("intro", ""),
        "duration": lesson.get("duration", 0), "favorite": lesson.get("favorite", 0),
        "completed": lesson.get("completed", 0), "listened": lesson.get("listened", 0),
        "last_cue": lesson.get("last_cue", 0), "step": lesson.get("step", 0),
        "best_shadow": lesson.get("best_shadow", 0), "best_dictation": lesson.get("best_dictation", 0),
        "cue_count": lesson.get("cue_count", 0), "created_at": lesson.get("created_at", 0),
        "transcript_status": lesson.get("transcript_status", ""), "source": lesson.get("source", ""),
    }


def seed_demo() -> None:
    seed_file = DEMO_DIR / "lessons.json"
    if store.setting("seeded") == "1":
        if seed_file.exists():
            dictionary.load_demo_words(seed_file)
        return
    store.set_setting("seeded", "1")
    if store.list_lessons():
        return
    if not seed_file.exists():
        return
    data = json.loads(seed_file.read_text(encoding="utf-8-sig"))
    now = time.time()
    for index, item in enumerate(data.get("lessons", [])):
        voicings = item.get("voicings") or {}
        for v in voicings.values():
            name = v.get("audio")
            if not name:
                continue
            src = DEMO_DIR / "audio" / name
            if src.exists():
                dst = MEDIA_DIR / name
                if not dst.exists():
                    shutil.copy2(src, dst)
        src = DEMO_DIR / "audio" / item["audio"]
        if not src.exists():
            continue
        dst = MEDIA_DIR / item["audio"]
        if not dst.exists():
            shutil.copy2(src, dst)
        try:
            duration, peaks = media.analyze_audio(dst)
        except Exception:  # noqa: BLE001
            duration, peaks = item.get("duration", 0), [0.0] * 720
        store.add_lesson(
            {
                "id": item["id"], "title": item["title"], "series": item.get("series", ""),
                "level": item.get("level", "入门"), "intro": item.get("intro", ""),
                "cover": item.get("cover", ""), "audio": item["audio"], "duration": duration,
                "peaks": peaks, "created_at": now - index * 60, "source": "demo",
                "transcript_status": "ready", "tags": [item.get("series", "")],
                "voicings": voicings,
            },
            item.get("cues", []),
        )
    dictionary.load_demo_words(DEMO_DIR / "lessons.json")


def start_job(target) -> str:
    job_id = uuid.uuid4().hex[:12]
    with JOBS_LOCK:
        JOBS[job_id] = {"status": "running", "progress": 0, "message": "准备中", "created": time.time()}

    def runner():
        def progress(ratio: float, message: str = ""):
            with JOBS_LOCK:
                JOBS[job_id]["progress"] = round(ratio * 100)
                if message:
                    JOBS[job_id]["message"] = message

        try:
            result = target(progress)
            with JOBS_LOCK:
                JOBS[job_id].update({"status": "done", "progress": 100, "message": "完成", "result": result})
        except Exception as exc:  # noqa: BLE001
            with JOBS_LOCK:
                JOBS[job_id].update({"status": "failed", "message": str(exc)})

    threading.Thread(target=runner, daemon=True).start()
    return job_id


# ---------------------------------------------------------------- 页面
@app.get("/")
def index():
    return send_from_directory(app.template_folder, "index.html")


@app.get("/favicon.ico")
def favicon():
    return send_from_directory(RES_DIR / "static", "favicon.svg", mimetype="image/svg+xml")


@app.get("/media/<path:filename>")
def media_file(filename: str):
    return send_from_directory(MEDIA_DIR, filename, conditional=True)


@app.errorhandler(413)
def too_large(_):
    return jsonify({"error": "文件过大，单个音频请控制在 300MB 以内"}), 413


@app.errorhandler(500)
def server_error(_):
    return jsonify({"error": "服务器内部错误，请查看控制台日志"}), 500


# ---------------------------------------------------------------- 概览
@app.get("/api/overview")
def api_overview():
    lessons = store.list_lessons()
    recent = lessons[:6]
    recent_id = store.setting("recent_lesson")
    cont = next((l for l in lessons if l["id"] == recent_id), None)
    if not cont:
        started = [l for l in lessons if l["listened"] > 0 and not l["completed"]]
        cont = started[0] if started else (lessons[0] if lessons else None)
    recommend = next((l for l in lessons if not l["completed"] and l["id"] != (cont or {}).get("id")), None)
    if not recommend and lessons:
        recommend = lessons[0]
    daily = store.daily_seconds(400)
    today = daily.get(day_str(), 0)
    streak, best = compute_streak(daily)
    totals = store.totals()
    return jsonify(
        {
            "today_seconds": round(today, 1),
            "streak": streak,
            "best_streak": best,
            "daily_goal": safe_int(store.setting("daily_goal"), 20),
            "continue": lesson_card(cont) if cont else None,
            "recommend": lesson_card(recommend) if recommend else None,
            "recent": [lesson_card(l) for l in recent],
            "totals": totals,
            "asr": asr.status(BASE_DIR),
            "daily": daily,
        }
    )


# ---------------------------------------------------------------- 课程
@app.get("/api/lessons")
def api_lessons():
    items = store.list_lessons(
        q=request.args.get("q", "").strip(),
        series=request.args.get("series", ""),
        level=request.args.get("level", ""),
        sort=request.args.get("sort", "recent"),
    )
    series = sorted({l["series"] for l in store.list_lessons() if l["series"]})
    return jsonify({"lessons": [lesson_card(l) for l in items], "series": series})


@app.get("/api/voices")
def api_voices():
    available = set()
    for lesson in store.list_lessons():
        available |= set((lesson.get("voicings") or {}).keys())
    items = []
    for v in VOICES:
        items.append({**v, "available": (not available) or v["key"] in available})
    return jsonify({"voices": items, "default": DEFAULT_VOICE, "current": store.setting("voice", DEFAULT_VOICE)})


@app.get("/api/lesson/<lesson_id>")
def api_lesson(lesson_id: str):
    lesson = store.get_lesson(lesson_id)
    if not lesson:
        abort(404)
    voice = request.args.get("voice") or store.setting("voice", DEFAULT_VOICE)
    if not is_voice(voice):
        voice = DEFAULT_VOICE
    voicings = lesson.get("voicings") or {}
    if voicings and voice not in voicings:
        voice = next(iter(voicings))
    chosen = voicings.get(voice)
    if chosen:
        times = chosen.get("times") or []
        cues = []
        for i, cue in enumerate(lesson.get("cues", [])):
            item = dict(cue)
            if i < len(times) and len(times[i]) >= 2:
                item["start"], item["end"] = float(times[i][0]), float(times[i][1])
            cues.append(item)
        lesson["cues"] = cues
        lesson["audio"] = chosen.get("audio") or lesson["audio"]
        lesson["duration"] = chosen.get("duration") or lesson.get("duration", 0)
    lesson["voice"] = voice
    lesson["voice_options"] = [
        {k: v[k] for k in ("key", "name", "accent", "gender", "desc")}
        for v in VOICES if (not voicings) or v["key"] in voicings
    ]
    vocab_words = sorted({v["word"].lower() for v in store.list_vocab()})
    return jsonify({"lesson": lesson, "audio_url": f"/media/{lesson['audio']}", "vocab": vocab_words})


@app.post("/api/lessons/import")
def api_import():
    if "audio" not in request.files:
        return jsonify({"error": "请选择音频文件"}), 400
    upload = request.files["audio"]
    ext = Path(upload.filename or "").suffix.lower()
    if ext not in AUDIO_EXT:
        return jsonify({"error": f"不支持的音频格式 {ext or '(未知)'}，请使用 mp3/wav/m4a/ogg/flac"}), 400
    title = (request.form.get("title") or "").strip() or Path(upload.filename).stem
    lesson_id = now_id("u")
    audio_name = f"{lesson_id}{ext}"
    target = MEDIA_DIR / audio_name
    upload.save(target)
    if target.stat().st_size == 0:
        target.unlink(missing_ok=True)
        return jsonify({"error": "音频文件为空"}), 400
    try:
        duration, peaks = media.analyze_audio(target)
    except media.AudioError as exc:
        target.unlink(missing_ok=True)
        return jsonify({"error": str(exc)}), 400

    cues: list[dict] = []
    status = "pending"
    sub = request.files.get("subtitle")
    if sub and sub.filename:
        sub_ext = Path(sub.filename).suffix.lower()
        if sub_ext not in SUB_EXT:
            target.unlink(missing_ok=True)
            return jsonify({"error": "字幕仅支持 srt / lrc / txt"}), 400
        blob = sub.read()
        raw = ""
        for enc in ("utf-8-sig", "utf-8", "gbk"):
            try:
                raw = blob.decode(enc)
                break
            except UnicodeDecodeError:
                continue
        cues = parse_subtitle(sub.filename, raw)
        status = "ready" if cues else "pending"

    lesson = store.add_lesson(
        {
            "id": lesson_id, "title": title, "series": (request.form.get("series") or "").strip(),
            "level": request.form.get("level") or "入门", "intro": (request.form.get("intro") or "").strip(),
            "cover": request.form.get("cover") or "#5b8def,#8ac4ff", "audio": audio_name,
            "duration": duration, "peaks": peaks, "source": "import", "transcript_status": status,
            "tags": [t.strip() for t in (request.form.get("tags") or "").split(",") if t.strip()],
        },
        cues,
    )
    return jsonify({"lesson": lesson, "has_subtitle": bool(cues)})


COVER_PALETTE = [
    "#5b8def,#8ac4ff", "#ff8a5c,#ffc371", "#35c4a0,#7be0c3",
    "#8e7cf0,#c3b8ff", "#f0a35b,#ffd08a", "#3fb5c9,#8fe0ec",
]


@app.post("/api/lessons/from-text")
def api_lesson_from_text():
    payload = request.get_json(silent=True) or {}
    form = request.form if not payload else {}

    upload = request.files.get("document")
    if upload and upload.filename:
        try:
            raw, file_title = textcourse.extract_document(upload.filename, upload.read())
        except textcourse.TextCourseError as exc:
            return jsonify({"error": str(exc)}), 400
    else:
        raw = str(payload.get("text") or form.get("text") or "").strip()
        file_title = ""
    if not raw.strip():
        return jsonify({"error": "请选择文字文档，或粘贴要生成课程的英文"}), 400

    title_hint = str(payload.get("title") or form.get("title") or "").strip()
    try:
        parsed = textcourse.parse_text(raw, title_hint)
    except textcourse.TextCourseError as exc:
        return jsonify({"error": str(exc)}), 400

    cues = parsed["cues"]
    title = title_hint or parsed["title"] or file_title or "文字课程"
    voice = str(payload.get("voice") or form.get("voice") or "").strip()
    if not is_voice(voice):
        voice = store.setting("voice", DEFAULT_VOICE)
    if not is_voice(voice):
        voice = DEFAULT_VOICE

    lesson_id = now_id("t")
    audio_name = f"{lesson_id}_{voice}.mp3"
    target = MEDIA_DIR / audio_name
    series = str(payload.get("series") or form.get("series") or "我的课程").strip()
    level = str(payload.get("level") or form.get("level") or "入门").strip() or "入门"
    intro = str(payload.get("intro") or form.get("intro") or "").strip() or f"由文字稿自动生成 · 共 {len(cues)} 句"
    cover = COVER_PALETTE[sum(ord(ch) for ch in lesson_id) % len(COVER_PALETTE)]

    def task(progress):
        try:
            times, duration, peaks = textcourse.synthesize(cues, voice, target, progress)
        except Exception:
            target.unlink(missing_ok=True)
            raise
        rows = [
            {
                "start": times[i][0] if i < len(times) else 0,
                "end": times[i][1] if i < len(times) else 0,
                "en": cue["en"], "zh": cue["zh"], "note": "", "keywords": [],
            }
            for i, cue in enumerate(cues)
        ]
        store.add_lesson(
            {
                "id": lesson_id, "title": title, "series": series, "level": level,
                "intro": intro, "cover": cover, "audio": audio_name, "duration": duration,
                "peaks": peaks, "source": "text", "transcript_status": "ready",
                "tags": [series] if series else [],
                "voicings": {voice: {"audio": audio_name, "duration": duration, "times": times}},
            },
            rows,
        )
        return {
            "lesson_id": lesson_id, "title": title, "count": len(rows),
            "duration": duration, "voice": voice,
        }

    job = start_job(task)
    return jsonify({"job": job, "title": title, "sentences": len(cues)})


@app.post("/api/lesson/<lesson_id>/meta")
def api_lesson_meta(lesson_id: str):
    if not store.get_lesson(lesson_id):
        abort(404)
    data = request.get_json(silent=True) or {}
    store.update_meta(lesson_id, data)
    return jsonify({"ok": True})


@app.delete("/api/lesson/<lesson_id>")
def api_lesson_delete(lesson_id: str):
    lesson = store.delete_lesson(lesson_id)
    if not lesson:
        abort(404)
    audio = MEDIA_DIR / lesson["audio"]
    audio.unlink(missing_ok=True)
    if store.setting("recent_lesson") == lesson_id:
        store.set_setting("recent_lesson", "")
    return jsonify({"ok": True})


@app.post("/api/lesson/<lesson_id>/cue/<int:cue_id>")
def api_cue_update(lesson_id: str, cue_id: int):
    data = request.get_json(silent=True) or {}
    store.update_cue(cue_id, data)
    return jsonify({"ok": True})


@app.post("/api/lesson/<lesson_id>/cues")
def api_cues_replace(lesson_id: str):
    if not store.get_lesson(lesson_id):
        abort(404)
    cues = (request.get_json(silent=True) or {}).get("cues", [])
    clean = [
        {
            "start": float(c.get("start", 0)), "end": float(c.get("end", 0)),
            "en": str(c.get("en", "")), "zh": str(c.get("zh", "")), "note": str(c.get("note", "")),
            "keywords": c.get("keywords", []),
        }
        for c in cues
        if str(c.get("en", "")).strip() or str(c.get("zh", "")).strip()
    ]
    store.replace_cues(lesson_id, clean)
    return jsonify({"ok": True, "count": len(clean)})


@app.get("/api/lesson/<lesson_id>/srt")
def api_lesson_srt(lesson_id: str):
    lesson = store.get_lesson(lesson_id)
    if not lesson:
        abort(404)
    text = to_srt(lesson["cues"])
    name = re.sub(r'[\\/:*?"<>|]', "_", lesson["title"]) + ".srt"
    tmp = Path(tempfile.mkdtemp()) / name
    tmp.write_text(text, encoding="utf-8-sig")
    return send_file(tmp, as_attachment=True, download_name=name, mimetype="application/x-subrip")


@app.post("/api/lesson/<lesson_id>/generate")
def api_generate(lesson_id: str):
    lesson = store.get_lesson(lesson_id)
    if not lesson:
        abort(404)
    if not asr.status(BASE_DIR)["available"]:
        return jsonify({"error": "未安装 Vosk 模型，请查看“设置 → 离线识别”说明"}), 400
    audio_path = MEDIA_DIR / lesson["audio"]

    def task(progress):
        def cb(ratio):
            progress(ratio, "正在识别语音")

        words = asr.transcribe_file(BASE_DIR, audio_path, cb)
        cues = asr.words_to_cues(words)
        if not cues:
            raise RuntimeError("没有识别到有效语音，请换一段更清晰的音频")
        store.replace_cues(lesson_id, cues)
        store.update_meta(lesson_id, {"transcript_status": "ready"})
        return {"count": len(cues)}

    return jsonify({"job": start_job(task)})


@app.get("/api/jobs/<job_id>")
def api_job(job_id: str):
    job = JOBS.get(job_id)
    if not job:
        abort(404)
    return jsonify(job)


@app.post("/api/lesson/<lesson_id>/progress")
def api_progress(lesson_id: str):
    data = request.get_json(silent=True) or {}
    store.progress(
        lesson_id,
        last_cue=data.get("last_cue"),
        listened_add=float(data.get("listened_add", 0) or 0),
        completed=data.get("completed"),
        step=data.get("step"),
    )
    if data.get("listened_add"):
        store.add_session(float(data["listened_add"]), "listen", lesson_id)
    return jsonify({"ok": True})


@app.post("/api/session")
def api_session():
    data = request.get_json(silent=True) or {}
    store.add_session(float(data.get("seconds", 0) or 0), data.get("kind", "listen"), data.get("lesson_id", ""))
    return jsonify({"ok": True})


@app.get("/api/asr/status")
def api_asr_status():
    return jsonify(asr.status(BASE_DIR))


# ---------------------------------------------------------------- 生词
@app.get("/api/vocab")
def api_vocab():
    return jsonify({"vocab": store.list_vocab(request.args.get("q", "").strip())})


@app.post("/api/vocab")
def api_vocab_add():
    data = request.get_json(silent=True) or {}
    try:
        item = store.add_vocab(data)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    return jsonify({"vocab": item})


@app.post("/api/vocab/<int:vocab_id>/review")
def api_vocab_review(vocab_id: int):
    data = request.get_json(silent=True) or {}
    item = store.review_vocab(vocab_id, int(data.get("delta", 1)))
    if not item:
        abort(404)
    return jsonify({"vocab": item})


@app.delete("/api/vocab/<int:vocab_id>")
def api_vocab_delete(vocab_id: int):
    store.delete_vocab(vocab_id)
    return jsonify({"ok": True})


@app.get("/api/dict/<word>")
def api_dict(word: str):
    return jsonify(dictionary.lookup(word))


# ---------------------------------------------------------------- 跟读评分
@app.post("/api/shadow")
def api_shadow():
    lesson_id = request.form.get("lesson_id", "")
    cue_id = request.form.get("cue_id", "")
    mode = request.form.get("mode", "sentence")
    target = request.form.get("target", "").strip()
    cues_raw = request.form.get("cues", "")
    cue_texts: list[str] | None = None
    if cues_raw:
        try:
            cue_texts = [str(x) for x in json.loads(cues_raw)]
        except ValueError:
            cue_texts = None
    upload = request.files.get("audio")
    if not upload:
        return jsonify({"error": "没有收到录音"}), 400
    if not target:
        lesson = store.get_lesson(lesson_id)
        if lesson:
            target = next((c["en"] for c in lesson["cues"] if str(c["id"]) == str(cue_id)), "")
    if not target:
        return jsonify({"error": "缺少跟读目标句"}), 400
    if not asr.status(BASE_DIR)["available"]:
        return jsonify({"error": "未安装 Vosk 模型，无法进行本地评分"}), 400
    tmpdir = Path(tempfile.mkdtemp())
    webm = tmpdir / "rec.webm"
    upload.save(webm)
    wav = tmpdir / "rec.wav"
    try:
        media.to_wav(webm, wav, 16000)
        result = asr.score_reading(BASE_DIR, wav, target, cue_texts)
    except media.AudioError as exc:
        shutil.rmtree(tmpdir, ignore_errors=True)
        return jsonify({"error": str(exc)}), 400
    duration = media.wav_info(wav)[0] if wav.exists() else 0
    shutil.rmtree(tmpdir, ignore_errors=True)
    if result.get("ok"):
        result["mode"] = mode
        result["best"] = store.set_best(lesson_id, "shadow", result["score"]) if lesson_id else result["score"]
        store.add_session(min(duration, 600), "review" if mode == "full" else "shadow", lesson_id)
    return jsonify(result)


@app.post("/api/dictation")
def api_dictation():
    data = request.get_json(silent=True) or {}
    lesson_id = str(data.get("lesson_id", ""))
    target = str(data.get("target", "")).strip()
    answer = str(data.get("answer", ""))
    if not target:
        return jsonify({"error": "缺少听写目标文本"}), 400
    result = asr.compare_dictation(target, answer)
    if not result.get("ok"):
        return jsonify(result), 400
    if lesson_id and store.get_lesson(lesson_id):
        result["best"] = store.set_best(lesson_id, "dictation", result["score"])
        seconds = float(data.get("seconds", 0) or 0)
        if seconds > 0:
            store.add_session(min(seconds, 600), "dictation", lesson_id)
    else:
        result["best"] = result["score"]
    return jsonify(result)


# ---------------------------------------------------------------- 统计
@app.get("/api/stats")
def api_stats():
    days = store.daily_seconds(120)
    streak, best = compute_streak(days)
    totals = store.totals()
    series: dict[str, dict] = {}
    for lesson in store.list_lessons():
        key = lesson["series"] or "未分类"
        slot = series.setdefault(key, {"series": key, "total": 0, "done": 0, "seconds": 0})
        slot["total"] += 1
        slot["done"] += 1 if lesson["completed"] else 0
        slot["seconds"] += lesson["listened"] or 0
    return jsonify(
        {
            "daily": days,
            "streak": streak,
            "best_streak": best,
            "totals": totals,
            "series": list(series.values()),
            "goal": safe_int(store.setting("daily_goal"), 20),
        }
    )


# ---------------------------------------------------------------- 设置与数据
@app.get("/api/settings")
def api_settings():
    return jsonify({"settings": store.all_settings(), "asr": asr.status(BASE_DIR), "data_dir": str(DATA_DIR)})


@app.post("/api/settings")
def api_settings_set():
    data = request.get_json(silent=True) or {}
    allowed = {"theme", "default_speed", "loop_count", "loop_gap", "subtitle_mode", "daily_goal", "voice"}
    for key, value in data.items():
        if key in allowed:
            if key == "voice" and not is_voice(str(value)):
                continue
            store.set_setting(key, value)
    return jsonify({"settings": store.all_settings()})


@app.get("/api/backup")
def api_backup():
    payload = store.export_all()
    name = f"听伴本地版_备份_{datetime.now().strftime('%Y%m%d_%H%M')}.json"
    tmp = Path(tempfile.mkdtemp()) / name
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
    return send_file(tmp, as_attachment=True, download_name=name, mimetype="application/json")


@app.post("/api/restore")
def api_restore():
    upload = request.files.get("backup")
    if not upload:
        return jsonify({"error": "请选择备份文件"}), 400
    try:
        payload = json.loads(upload.read().decode("utf-8-sig"))
    except (UnicodeDecodeError, ValueError):
        return jsonify({"error": "备份文件格式不正确"}), 400
    lessons = payload.get("lessons", [])
    cues = payload.get("cues", [])
    with store._conn() as conn:  # noqa: SLF001
        conn.execute("DELETE FROM lessons")
        conn.execute("DELETE FROM cues")
        conn.execute("DELETE FROM vocab")
        conn.execute("DELETE FROM sessions")
        cols = ["id", "title", "series", "level", "intro", "cover", "tags", "audio", "duration",
                "peaks", "created_at", "favorite", "completed", "last_cue", "listened", "step",
                "best_shadow", "best_dictation", "source", "transcript_status"]
        for item in lessons:
            values = []
            for col in cols:
                if col in ("id", "title", "audio"):
                    values.append(item.get(col, ""))
                elif col in ("duration", "created_at", "favorite", "completed", "last_cue", "listened",
                             "step", "best_shadow", "best_dictation"):
                    values.append(item.get(col, 0) or 0)
                else:
                    values.append(item.get(col, "") or "")
            conn.execute(
                f"INSERT OR REPLACE INTO lessons({','.join(cols)}) VALUES({','.join('?' for _ in cols)})",
                tuple(values),
            )
        for cue in cues:
            conn.execute(
                'INSERT INTO cues(lesson_id,idx,start,"end",en,zh,note,keywords,starred) VALUES(?,?,?,?,?,?,?,?,?)',
                (cue.get("lesson_id"), cue.get("idx", 0), cue.get("start", 0), cue.get("end", 0),
                 cue.get("en", ""), cue.get("zh", ""), cue.get("note", ""), cue.get("keywords", "[]"),
                 cue.get("starred", 0)),
            )
        for item in payload.get("vocab", []):
            conn.execute(
                """INSERT OR IGNORE INTO vocab(word,phonetic,pos,meaning,sentence,lesson_id,lesson_title,
                   created_at,reviews,mastery) VALUES(?,?,?,?,?,?,?,?,?,?)""",
                (item.get("word", ""), item.get("phonetic", ""), item.get("pos", ""), item.get("meaning", ""),
                 item.get("sentence", ""), item.get("lesson_id", ""), item.get("lesson_title", ""),
                 item.get("created_at", time.time()), item.get("reviews", 0), item.get("mastery", 0)),
            )
        for item in payload.get("sessions", []):
            conn.execute(
                "INSERT INTO sessions(day,seconds,kind,lesson_id) VALUES(?,?,?,?)",
                (item.get("day"), item.get("seconds", 0), item.get("kind", "listen"), item.get("lesson_id", "")),
            )
    for key, value in (payload.get("settings") or {}).items():
        store.set_setting(key, value)
    return jsonify({"ok": True, "lessons": len(lessons)})


@app.post("/api/reset")
def api_reset():
    scope = (request.get_json(silent=True) or {}).get("scope", "progress")
    if scope == "progress":
        with store._conn() as conn:
            conn.execute("DELETE FROM sessions")
            conn.execute("UPDATE lessons SET completed=0, last_cue=0, listened=0, step=0")
        store.set_setting("recent_lesson", "")
    else:
        with store._conn() as conn:
            conn.execute("DELETE FROM lessons")
            conn.execute("DELETE FROM cues")
            conn.execute("DELETE FROM vocab")
            conn.execute("DELETE FROM sessions")
        for item in MEDIA_DIR.iterdir():
            if item.is_file():
                item.unlink(missing_ok=True)
        store.set_setting("seeded", "0")
        seed_demo()
    return jsonify({"ok": True})


# ---------------------------------------------------------------- 启动
def open_browser(url: str) -> None:
    time.sleep(1.2)
    try:
        webbrowser.open(url)
    except Exception:  # noqa: BLE001
        print(f"请手动在浏览器打开：{url}")


def main() -> None:
    parser = argparse.ArgumentParser(description="听伴本地版")
    parser.add_argument("--port", type=int, default=5000)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()

    seed_demo()
    port = args.port
    url = f"http://127.0.0.1:{port}/"
    print("=" * 56)
    print("  听伴本地版 · TingMate Local")
    print(f"  服务地址：{url}")
    print(f"  数据目录：{DATA_DIR}")
    print("  关闭此窗口即可退出程序")
    print("=" * 56)
    if not args.no_browser:
        threading.Thread(target=open_browser, args=(url,), daemon=True).start()
    app.run(host="127.0.0.1", port=port, threaded=True, debug=False, use_reloader=False)


if __name__ == "__main__":
    main()
