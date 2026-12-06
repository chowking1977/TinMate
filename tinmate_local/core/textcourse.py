"""文字生成课程：把 TXT / Markdown / Word 文档变成可跟读的课程。

流程：提取文字 → 识别标题与中英对照 → 英文分句 → 逐句神经网络语音 →
按句拼接为一条 MP3，并记录每句的时间轴，供播放器逐句定位。

网络不可用时自动回退到 Windows 系统语音，保证离线也能生成课程。
"""
from __future__ import annotations

import array
import asyncio
import io
import re
import subprocess
import sys
import tempfile
import wave
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

from core import media
from core.voices import DEFAULT_VOICE, VOICE_MAP

SAMPLE_RATE = 24000
TARGET_PEAK = 0.82
FADE_MS = 15
MAX_SENTENCES = 60
MAX_CHARS = 20000
DOC_EXT = {".txt", ".md", ".markdown", ".text", ".docx"}

_GAP = 0.34
_GAP_END = 0.5
_TAIL_SILENCE = 0.3

_CJK = re.compile(r"[\u4e00-\u9fff]")
_LATIN = re.compile(r"[A-Za-z]")
_HEADING = re.compile(r"^(#{1,6})\s+(.*)$")
_BULLET = re.compile(r"^(?:[-*•·]|\d{1,3}[.)、])\s+")
_SKIP_LINE = re.compile(
    r"^(unit|lesson|chapter|module|part|section)\s+\d+|^第[一二三四五六七八九十0-9]+(单元|课|章|部分)",
    re.I,
)
_SPEAKER = re.compile(r"^([A-Za-z\u4e00-\u9fff][A-Za-z\u4e00-\u9fff .'-]{0,14})[:：]\s+(.*)$")
_SPEAKER_NAMES = {
    "a", "b", "c", "d", "man", "woman", "boy", "girl", "mom", "dad", "mum",
    "mother", "father", "teacher", "student", "guide", "doctor", "nurse",
    "waiter", "customer", "host", "guest", "narrator", "speaker", "announcer",
    "tom", "lily", "jack", "anna", "mike", "jane", "li ming", "wang",
}
_ABBR = [
    "Mr.", "Mrs.", "Ms.", "Dr.", "Prof.", "St.", "Mt.", "etc.",
    "e.g.", "i.e.", "U.S.", "U.K.", "No.", "vs.",
]
_ABBR_RE = re.compile("|".join(re.escape(a) for a in _ABBR))
_TIME_ABBR_RE = re.compile(r"a\.m\.|p\.m\.", re.I)


class TextCourseError(RuntimeError):
    pass


# ---------------------------------------------------------------- 文本读取
def extract_document(filename: str, blob: bytes) -> tuple[str, str]:
    """返回 (纯文本, 文件名去扩展名)。支持 txt / md / docx。"""
    name = Path(filename or "文字课程")
    ext = name.suffix.lower()
    if ext not in DOC_EXT:
        raise TextCourseError("仅支持 TXT / Markdown / Word(.docx) 文档")
    if ext == ".docx":
        return _docx_text(blob), name.stem
    text = ""
    for enc in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            text = blob.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    else:
        text = blob.decode("utf-8", errors="ignore")
    return text, name.stem


def _docx_text(blob: bytes) -> str:
    try:
        with zipfile.ZipFile(io.BytesIO(blob)) as zf:
            xml = zf.read("word/document.xml")
    except (KeyError, zipfile.BadZipFile) as exc:
        raise TextCourseError("无法读取这个 Word 文档，请另存为 .docx 或 .txt 后再试") from exc
    try:
        root = ET.fromstring(xml)
    except ET.ParseError as exc:
        raise TextCourseError("Word 文档内容损坏，无法解析") from exc
    ns = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    lines = []
    for para in root.iter(f"{ns}p"):
        line = "".join(node.text or "" for node in para.iter(f"{ns}t")).strip()
        if line:
            lines.append(line)
    return "\n".join(lines)


# ---------------------------------------------------------------- 分句
def parse_text(raw: str, title_hint: str = "") -> dict:
    """把任意文字整理成课程：标题 + 逐句中英对照。"""
    text = (
        (raw or "")
        .replace("\r\n", "\n")
        .replace("\r", "\n")
        .replace("\ufeff", "")
        .replace("\u200b", "")
    )
    if not text.strip():
        raise TextCourseError("没有读到文字内容")
    if len(text.strip()) > MAX_CHARS:
        raise TextCourseError(f"文字太长（超过 {MAX_CHARS} 字），请拆成多节后分别导入")

    title = title_hint.strip()
    cues: list[dict] = []
    last_from_line = -1
    for raw_line in text.split("\n"):
        line = raw_line.strip()
        if not line:
            continue
        heading = _HEADING.match(line)
        if heading:
            if not title:
                title = heading.group(2).strip()
            continue
        if _SKIP_LINE.match(line):
            if not title and len(line) <= 60:
                title = line
            continue
        line = _BULLET.sub("", line).strip()
        if not line:
            continue

        en, zh = _split_bilingual(line)
        if zh:
            en = _strip_speaker(en)

        # 纯中文行：作为上一句的译文
        if _is_chinese_line(line):
            if cues and cues[-1]["zh"] == "" and last_from_line == len(cues) - 1:
                cues[-1]["zh"] = line
            continue

        if not en:
            continue
        en = _strip_speaker(en)
        parts = split_sentences(en)
        if not parts:
            continue
        for i, sentence in enumerate(parts):
            cues.append({
                "en": sentence,
                "zh": zh if len(parts) == 1 else "",
                "note": "",
                "keywords": [],
            })
        last_from_line = len(cues) - 1

    if not cues:
        raise TextCourseError("没有识别到英文句子，请确认文档里是英文内容")
    if len(cues) > MAX_SENTENCES:
        raise TextCourseError(
            f"文档共 {len(cues)} 句，超过 {MAX_SENTENCES} 句上限。请拆成多节后分别导入"
        )
    return {"title": title, "cues": cues}


def _split_bilingual(line: str) -> tuple[str, str]:
    """识别 "English | 中文" 或 Tab 分隔的双语行。"""
    for sep in ("|", "｜", "\t"):
        if sep not in line:
            continue
        left, right = (part.strip() for part in line.split(sep, 1))
        if not left or not right:
            continue
        left_cn, right_cn = _is_chinese_line(left), _is_chinese_line(right)
        if not left_cn and right_cn:
            return left, right
        if left_cn and not right_cn:
            return right, left
        return left, right
    return line, ""


def _is_chinese_line(text: str) -> bool:
    cjk = len(_CJK.findall(text))
    latin = len(_LATIN.findall(text))
    return cjk >= 2 and latin < 5


def _strip_speaker(text: str) -> str:
    match = _SPEAKER.match(text)
    if not match:
        return text
    label = match.group(1).strip().lower()
    rest = match.group(2).strip()
    if label in _SPEAKER_NAMES or len(label) <= 2:
        return rest
    return text


def split_sentences(text: str) -> list[str]:
    text = re.sub(r"\s+", " ", text).strip()
    if not text:
        return []
    tokens: dict[str, str] = {}

    def protect(match: re.Match) -> str:
        key = f"\u0001{len(tokens)}\u0001"
        tokens[key] = match.group(0)
        return key

    def protect_time(match: re.Match) -> str:
        key = f"\u0002{len(tokens)}\u0002"
        tokens[key] = match.group(0)
        return key

    protected = _TIME_ABBR_RE.sub(protect_time, text)
    protected = _ABBR_RE.sub(protect, protected)
    # 时间缩写常用于句尾（9 a.m. He ...），后面紧跟大写时按句末处理
    protected = re.sub(r"(\u0002\d+\u0002)\s+(?=[A-Z\"“])", r"\1\n", protected)
    protected = re.sub(r'([.!?]["\'”’)\]]*)\s+', r"\1\n", protected)
    parts = []
    for piece in protected.split("\n"):
        piece = piece.strip()
        if not piece:
            continue
        for key, value in tokens.items():
            piece = piece.replace(key, value)
        parts.append(piece)
    return parts


# ---------------------------------------------------------------- 语音合成
def _edge_voice(key: str) -> str:
    return VOICE_MAP.get(key, VOICE_MAP[DEFAULT_VOICE])["voice"]


async def _synth_batch(items: list[dict], voice: str, sem_size: int = 3) -> None:
    import edge_tts

    sem = asyncio.Semaphore(sem_size)

    async def one(item: dict) -> None:
        async with sem:
            try:
                await edge_tts.Communicate(item["text"], voice).save(str(item["mp3"]))
                if not _valid_mp3(item["mp3"]):
                    item["error"] = "语音文件为空"
            except Exception as exc:  # noqa: BLE001
                item["error"] = str(exc)

    await asyncio.gather(*[one(item) for item in items])


def _valid_mp3(path: Path) -> bool:
    try:
        return path.stat().st_size > 2000
    except OSError:
        return False


def synthesize(
    cues: list[dict],
    voice_key: str,
    out_mp3: Path,
    progress=None,
) -> tuple[list[list[float]], float, list[float]]:
    """逐句合成并拼接，返回 (句时间轴, 总时长, 波形峰值)。"""

    def report(ratio: float, message: str = "") -> None:
        if progress:
            progress(max(0.0, min(1.0, ratio)), message)

    total = len(cues)
    voice = _edge_voice(voice_key)
    out_mp3 = Path(out_mp3)
    out_mp3.parent.mkdir(parents=True, exist_ok=True)
    report(0.03, f"共 {total} 句，正在合成语音")

    with tempfile.TemporaryDirectory(prefix="tingmate_tts_") as tmp_dir:
        tmp = Path(tmp_dir)
        items = [
            {
                "text": str(cue.get("en", "")).strip(),
                "mp3": tmp / f"s{index}.mp3",
                "wav": tmp / f"s{index}.wav",
                "raw": tmp / f"s{index}_raw.wav",
            }
            for index, cue in enumerate(cues)
        ]

        batch_size = 8
        done = 0
        for start in range(0, total, batch_size):
            chunk = items[start : start + batch_size]
            for _ in range(2):
                todo = [item for item in chunk if not _valid_mp3(item["mp3"])]
                if not todo:
                    break
                for item in todo:
                    item["mp3"].unlink(missing_ok=True)
                try:
                    asyncio.run(_synth_batch(todo, voice))
                except Exception as exc:  # noqa: BLE001
                    for item in todo:
                        item["error"] = str(exc)
            done += len(chunk)
            report(0.03 + 0.67 * (done / total), f"已合成 {min(done, total)}/{total} 句")

        # 网络失败的句子回退系统语音
        fallback = [item for item in items if not _valid_mp3(item["mp3"])]
        if fallback:
            if sys.platform != "win32":
                raise TextCourseError("语音合成失败：请检查网络连接后重试")
            report(0.71, f"神经网络语音不可用，正在用系统语音补合成 {len(fallback)} 句")
            for item in fallback:
                try:
                    _sapi_synth(item["text"], item["raw"])
                except Exception as exc:  # noqa: BLE001
                    raise TextCourseError(f"语音合成失败：{exc}") from exc

        chunks: list[array.array] = []
        cursor = 0
        times: list[list[float]] = []
        for index, item in enumerate(items):
            source = item["mp3"] if _valid_mp3(item["mp3"]) else item["raw"]
            try:
                media.to_wav(source, item["wav"], sr=SAMPLE_RATE)
            except media.AudioError as exc:
                raise TextCourseError(str(exc)) from exc
            samples = _read_wav(item["wav"])
            if not samples:
                raise TextCourseError("语音合成结果为空，请重试")
            samples = _normalize(samples)
            if index == 0:
                gap = 0.0
            else:
                gap = _GAP_END if str(cues[index - 1].get("en", "")).rstrip()[-1:] in "?!" else _GAP
            if gap:
                pad = array.array("h", [0]) * int(SAMPLE_RATE * gap)
                chunks.append(pad)
                cursor += len(pad)
            start_sec = cursor / SAMPLE_RATE
            chunks.append(samples)
            cursor += len(samples)
            times.append([round(start_sec, 2), round(cursor / SAMPLE_RATE, 2)])
            report(0.71 + 0.09 * ((index + 1) / total), "正在拼接整段音频")

        tail = array.array("h", [0]) * int(SAMPLE_RATE * _TAIL_SILENCE)
        chunks.append(tail)
        cursor += len(tail)
        final_wav = tmp / "final.wav"
        _write_wav(final_wav, chunks)
        report(0.84, "正在编码 MP3")

        if not _encode_mp3(final_wav, out_mp3):
            raise TextCourseError("音频编码失败，请检查 ffmpeg 是否可用")
        duration = round(cursor / SAMPLE_RATE, 2)
        peaks = media.peaks_from_wav(final_wav)
        report(0.99, "即将完成")
    return times, duration, peaks


def _read_wav(path: Path) -> array.array:
    try:
        with wave.open(str(path), "rb") as wf:
            if wf.getnchannels() != 1 or wf.getsampwidth() != 2:
                return array.array("h")
            raw = wf.readframes(wf.getnframes())
    except wave.Error:
        return array.array("h")
    samples = array.array("h")
    samples.frombytes(raw[: (len(raw) // 2) * 2])
    return samples


def _normalize(samples: array.array) -> array.array:
    peak = max(max(samples), -min(samples)) or 1
    scale = min(3.0, TARGET_PEAK * 32768 / peak)
    fade = min(int(SAMPLE_RATE * FADE_MS / 1000), len(samples) // 4)
    n = len(samples)
    for i in range(n):
        value = samples[i] * scale
        if i < fade:
            value *= i / fade
        elif i >= n - fade:
            value *= (n - 1 - i) / fade
        samples[i] = max(-32768, min(32767, int(round(value))))
    return samples


def _write_wav(path: Path, chunks: list[array.array]) -> None:
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        for chunk in chunks:
            wf.writeframes(chunk.tobytes())


def _encode_mp3(src: Path, dst: Path) -> bool:
    proc = subprocess.run(
        [
            media.ffmpeg_exe(), "-hide_banner", "-loglevel", "error", "-y",
            "-i", str(src), "-ac", "1", "-ar", str(SAMPLE_RATE),
            "-codec:a", "libmp3lame", "-b:a", "64k", str(dst),
        ],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=0x08000000 if sys.platform == "win32" else 0,
    )
    return proc.returncode == 0 and dst.exists() and dst.stat().st_size > 2000


def _sapi_synth(text: str, out_wav: Path) -> None:
    """Windows 系统语音兜底，网络不可用时也能生成音频。"""
    txt = out_wav.with_suffix(".txt")
    txt.write_text(text, encoding="utf-8")
    wav_path = str(out_wav).replace("'", "''")
    txt_path = str(txt).replace("'", "''")
    script = (
        "Add-Type -AssemblyName System.Speech;"
        "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer;"
        "$s.Rate = 0;"
        f"$s.SetOutputToWaveFile('{wav_path}');"
        f"$text = Get-Content -Raw -Encoding UTF8 '{txt_path}';"
        "$s.Speak($text);"
        "$s.Dispose();"
    )
    proc = subprocess.run(
        ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        creationflags=0x08000000 if sys.platform == "win32" else 0,
        timeout=120,
    )
    if proc.returncode != 0 or not out_wav.exists() or out_wav.stat().st_size < 1000:
        detail = proc.stderr.decode("utf-8", "ignore").strip().splitlines()[-1:] or []
        raise TextCourseError("系统语音合成失败" + (f"：{detail[0]}" if detail else ""))
