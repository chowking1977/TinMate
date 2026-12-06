"""Vosk 离线英文识别：字幕生成 + 跟读评分。"""
from __future__ import annotations

import array
import difflib
import json
import re
import threading
import wave
from pathlib import Path

from . import media

_MODEL = None
_MODEL_PATH: str | None = None
_LOCK = threading.Lock()

WORD_RE = re.compile(r"[a-z0-9']+")
CJK = re.compile(r"[\u4e00-\u9fff]")


def find_model(base_dir: Path) -> Path | None:
    roots = [base_dir / "models", Path(__file__).resolve().parent.parent / "models"]
    meipass = getattr(__import__("sys"), "_MEIPASS", "")
    if meipass:
        roots.append(Path(meipass) / "models")
    for root in roots:
        if not root or not root.exists():
            continue
        for item in sorted(root.iterdir()):
            if item.is_dir() and item.name.startswith("vosk-model"):
                return item
    return None


def status(base_dir: Path) -> dict:
    path = Path(_MODEL_PATH) if _MODEL_PATH else find_model(base_dir)
    size = 0
    if path and path.exists():
        for f in path.rglob("*"):
            if f.is_file():
                size += f.stat().st_size
    return {
        "available": bool(path and path.exists()),
        "loaded": _MODEL is not None,
        "path": str(path) if path else "",
        "size_mb": round(size / 1024 / 1024, 1),
    }


def _ensure_model(base_dir: Path):
    global _MODEL, _MODEL_PATH
    with _LOCK:
        if _MODEL is not None:
            return _MODEL
        path = find_model(base_dir)
        if not path:
            raise RuntimeError("未找到 Vosk 模型，请将 vosk-model-small-en-us-0.15 放到 models/ 目录")
        from vosk import Model, SetLogLevel

        SetLogLevel(-1)
        _MODEL = Model(str(path))
        _MODEL_PATH = str(path)
        return _MODEL


def _read_wav(path: Path) -> tuple[array.array, int]:
    with wave.open(str(path), "rb") as wf:
        rate = wf.getframerate()
        raw = wf.readframes(wf.getnframes())
    samples = array.array("h")
    samples.frombytes(raw[: (len(raw) // 2) * 2])
    return samples, rate


def rms_volume(samples: array.array) -> float:
    if not samples:
        return 0.0
    chunks = samples[: 16000 * 30]
    peak = max(max(chunks), -min(chunks))
    return round(peak / 32768.0, 4)


def transcribe_wav(base_dir: Path, wav_path: Path, progress=None) -> list[dict]:
    """返回词级结果 [{word,start,end,conf}]。"""
    from vosk import KaldiRecognizer

    model = _ensure_model(base_dir)
    rec = KaldiRecognizer(model, 16000)
    rec.SetWords(True)
    words: list[dict] = []
    duration, _ = media.wav_info(wav_path)
    with wave.open(str(wav_path), "rb") as wf:
        total = wf.getnframes() or 1
        done = 0
        while True:
            data = wf.readframes(4000)
            if not data:
                break
            done += 4000
            if rec.AcceptWaveform(data):
                words.extend(json.loads(rec.Result()).get("result", []))
            if progress and total:
                progress(min(0.98, done / total))
        words.extend(json.loads(rec.FinalResult()).get("result", []))
    if progress:
        progress(1.0)
    return words


def transcribe_file(base_dir: Path, src: Path, progress=None) -> list[dict]:
    import tempfile

    with tempfile.TemporaryDirectory() as tmp:
        wav = Path(tmp) / "asr.wav"
        media.to_wav(src, wav, 16000)
        return transcribe_wav(base_dir, wav, progress)


def words_to_cues(words: list[dict]) -> list[dict]:
    """按停顿/长度把词流切成句，生成带时间轴的字幕。"""
    cues: list[dict] = []
    cur: list[dict] = []
    last_end = 0.0

    def flush() -> None:
        nonlocal cur
        if not cur:
            return
        text = " ".join(w["word"] for w in cur)
        text = text.strip()
        if text:
            text = text[0].upper() + text[1:] + "."
            cues.append(
                {
                    "start": round(cur[0]["start"], 3),
                    "end": round(cur[-1]["end"] + 0.25, 3),
                    "en": text,
                    "zh": "",
                    "note": "",
                    "keywords": [],
                }
            )
        cur = []

    for word in words:
        gap = word["start"] - last_end if last_end else 0
        if cur and (gap > 0.42 or (gap > 0.2 and len(cur) >= 7) or len(cur) >= 13):
            flush()
        cur.append(word)
        last_end = word["end"]
    flush()
    return cues


def normalize(text: str) -> list[str]:
    text = text.lower().replace("’", "'")
    text = re.sub(r"[^a-z0-9' ]", " ", text)
    return [w for w in WORD_RE.findall(text) if w]


def _edit_distance(a: str, b: str) -> int:
    if a == b:
        return 0
    if abs(len(a) - len(b)) > 2:
        return 3
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def word_feedback(target: list[str], got: list[str], confs: list[float] | None = None) -> list[dict]:
    """词级对错：ok=读对，wrong=读错，miss=漏读；附带识别信心(0-100)。"""
    matcher = difflib.SequenceMatcher(None, target, got, autojunk=False)
    status: list[dict] = []
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            for k, w in enumerate(target[i1:i2]):
                conf = confs[j1 + k] if confs and j1 + k < len(confs) else 0.0
                status.append({"w": w, "status": "ok", "conf": round(conf * 100)})
        elif tag == "replace":
            for k, w in enumerate(target[i1:i2]):
                conf = confs[j1 + k] if confs and j1 + k < len(confs) else 0.0
                status.append({"w": w, "status": "wrong", "conf": round(conf * 100)})
        elif tag == "delete":
            status.extend({"w": w, "status": "miss", "conf": 0} for w in target[i1:i2])
    return status


def cue_coverage(cue_texts: list[str], got: list[str]) -> list[dict]:
    """整段复盘时，逐句计算命中率（顺序敏感的对齐比例）。"""
    out = []
    for idx, text in enumerate(cue_texts):
        tokens = normalize(text)
        if not tokens:
            continue
        matcher = difflib.SequenceMatcher(None, tokens, got, autojunk=False)
        matched = sum(block.size for block in matcher.get_matching_blocks())
        out.append(
            {
                "idx": idx,
                "text": text,
                "coverage": round(min(1.0, matched / len(tokens)) * 100),
            }
        )
    return out


def compare_dictation(target: str, answer: str) -> dict:
    """听写批改：完全正确记 1 分，拼写接近记 0.6 分。"""
    target_words = normalize(target)
    got = normalize(answer)
    if not target_words:
        return {"ok": False, "error": "缺少听写目标文本"}
    if not got:
        return {
            "ok": True, "score": 0, "correct": 0, "close": 0, "wrong": len(target_words),
            "feedback": [{"w": w, "status": "miss"} for w in target_words],
            "expected": " ".join(target_words), "answer": "",
        }
    matcher = difflib.SequenceMatcher(None, target_words, got, autojunk=False)
    correct = close = wrong = 0
    feedback: list[dict] = []
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            correct += i2 - i1
            feedback.extend({"w": w, "status": "ok"} for w in target_words[i1:i2])
        elif tag == "replace":
            for k, word in enumerate(target_words[i1:i2]):
                guess = got[j1 + k] if j1 + k < j2 else ""
                if len(word) >= 4 and guess and _edit_distance(word, guess) <= 2:
                    close += 1
                    feedback.append({"w": word, "status": "close"})
                else:
                    wrong += 1
                    feedback.append({"w": word, "status": "wrong"})
        elif tag == "delete":
            wrong += i2 - i1
            feedback.extend({"w": w, "status": "miss"} for w in target_words[i1:i2])
    score = round(100 * (correct + 0.6 * close) / len(target_words))
    return {
        "ok": True,
        "score": max(0, min(100, score)),
        "correct": correct,
        "close": close,
        "wrong": wrong,
        "feedback": feedback,
        "expected": " ".join(target_words),
        "answer": " ".join(got),
    }


def score_reading(base_dir: Path, wav_path: Path, target_en: str, cue_texts: list[str] | None = None) -> dict:
    """把录音识别结果与目标句比对，输出 0-100 综合分与建议。

    维度权重按 TingMate 文档：准确度 45% + 流利度 30% + 完整度 25%，
    再经宽容曲线映射（原始 70 分展示约 82 分）。
    """
    samples, _ = _read_wav(wav_path)
    volume = rms_volume(samples)
    try:
        words = transcribe_wav(base_dir, wav_path)
    except RuntimeError as exc:
        return {"ok": False, "error": str(exc)}
    heard = " ".join(w["word"] for w in words)
    target = normalize(target_en)
    got = [w["word"] for w in words]
    confs = [float(w.get("conf", 1.0)) for w in words]
    matcher = difflib.SequenceMatcher(None, target, got, autojunk=False)
    matched = sum(block.size for block in matcher.get_matching_blocks())
    match_ratio = matched / len(target) if target else 0.0
    completeness = min(1.0, len(got) / max(1, len(target))) if target else 0.0

    # 发音准确度 = 词对齐命中率 与 识别信心 的加权（信心来自声学模型后验）
    matched_conf = []
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag in ("equal", "replace"):
            matched_conf.extend(confs[j1:j2])
    avg_conf = sum(matched_conf) / len(matched_conf) if matched_conf else 0.0
    accuracy = min(1.0, 0.55 * match_ratio + 0.45 * avg_conf) if target else 0.0

    spoken = 0.0
    if words:
        spoken = max(0.3, words[-1]["end"] - words[0]["start"])
    rate = len(got) / spoken if spoken else 0.0
    rate_score = max(0.0, 1.0 - abs(rate - 2.7) / 2.4)
    if not words:
        rate_score = 0.0
    # 流利度：语速得分再扣停顿惩罚（词间静音 >0.4s 记一次停顿）
    pauses = sum(1 for a, b in zip(words, words[1:]) if b["start"] - a["end"] > 0.4)
    fluency = max(0.0, rate_score - min(0.35, 0.08 * pauses))

    raw = 0.45 * accuracy + 0.30 * fluency + 0.25 * completeness
    score = 0 if not words else round(30 + raw * 75)
    if volume < 0.02 and words:
        score = min(score, 70)

    missing = []
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag in ("delete", "replace"):
            missing.extend(target[i1:i2])
    extra = []
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag in ("insert", "replace"):
            extra.extend(got[j1:j2])
    weak_words = [w for w, c in sorted(zip(got, confs), key=lambda x: x[1])[:3] if c < 0.85]

    tips: list[str] = []
    if not words:
        tips.append("没有识别到语音，请检查麦克风权限后重录")
    if volume < 0.02:
        tips.append("音量偏低，靠近麦克风再读一遍")
    if match_ratio < 0.6 and target:
        tips.append("有一部分词没有被识别出来，可放慢速度、逐词读清")
    if weak_words:
        tips.append(f"这几个词发音信心较低：{' / '.join(weak_words)}，可对照原声慢读")
    if pauses >= 3:
        tips.append(f"停顿 {pauses} 次偏多，试着把句子连起来读")
    if rate > 4.2:
        tips.append("语速偏快，建议跟着原声的节奏读")
    elif rate and rate < 1.6:
        tips.append("语速偏慢，试着连起来读，减少停顿")
    if not tips:
        tips.append("完成度不错，继续保持")

    return {
        "ok": True,
        "score": max(0, min(100, score)),
        "raw_score": round(raw * 100),
        "accuracy": round(accuracy * 100),
        "completeness": round(completeness * 100),
        "fluency": round(fluency * 100),
        "avg_conf": round(avg_conf * 100),
        "pauses": pauses,
        "weak_words": weak_words,
        "volume": volume,
        "rate": round(rate, 2),
        "heard": heard,
        "missing": missing[:8],
        "extra": extra[:8],
        "tips": tips,
        "word_feedback": word_feedback(target, got, confs),
        "cue_coverage": cue_coverage(cue_texts, got) if cue_texts else [],
        "words": words[:400],
    }
