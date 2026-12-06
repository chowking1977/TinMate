"""字幕解析与导出：SRT / LRC，双语自动分离。"""
from __future__ import annotations

import re

CJK = re.compile(r"[\u4e00-\u9fff]")
SRT_TIME = re.compile(
    r"(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})"
)
LRC_TIME = re.compile(r"\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]")


def _split_bilingual(text: str) -> tuple[str, str]:
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    en_parts, zh_parts = [], []
    for line in lines:
        (zh_parts if CJK.search(line) else en_parts).append(line)
    return " ".join(en_parts), " ".join(zh_parts)


def _to_seconds(h: str, m: str, s: str, ms: str) -> float:
    return int(h) * 3600 + int(m) * 60 + int(s) + int(ms.ljust(3, "0")) / 1000.0


def parse_srt(content: str) -> list[dict]:
    content = content.replace("\r\n", "\n").replace("\r", "\n").lstrip("\ufeff")
    blocks = re.split(r"\n\s*\n", content.strip())
    cues: list[dict] = []
    for block in blocks:
        match = SRT_TIME.search(block)
        if not match:
            continue
        start = _to_seconds(*match.groups()[:4])
        end = _to_seconds(*match.groups()[4:])
        text = block[match.end():].strip("\n ")
        # 去掉可能存在的序号行
        text = re.sub(r"^\d+\s*\n", "", text)
        en, zh = _split_bilingual(text)
        if not en and not zh:
            continue
        cues.append({"start": round(start, 3), "end": round(max(end, start + 0.3), 3), "en": en, "zh": zh})
    cues.sort(key=lambda c: c["start"])
    for cue in cues:
        cue.setdefault("note", "")
        cue.setdefault("keywords", [])
    return cues


def parse_lrc(content: str) -> list[dict]:
    content = content.replace("\r\n", "\n").replace("\r", "\n").lstrip("\ufeff")
    raw: list[tuple[float, str]] = []
    for line in content.splitlines():
        stamps = LRC_TIME.findall(line)
        if not stamps:
            continue
        text = LRC_TIME.sub("", line).strip()
        if not text:
            continue
        for h, m, frac in stamps:
            sec = int(h) * 60 + int(m) + (int(frac.ljust(3, "0")) / 1000.0 if frac else 0)
            raw.append((sec, text))
    raw.sort(key=lambda x: x[0])
    cues: list[dict] = []
    for i, (sec, text) in enumerate(raw):
        nxt = raw[i + 1][0] if i + 1 < len(raw) else sec + 3.0
        en, zh = _split_bilingual(text)
        cues.append(
            {
                "start": round(sec, 3),
                "end": round(max(nxt - 0.05, sec + 0.4), 3),
                "en": en,
                "zh": zh,
                "note": "",
                "keywords": [],
            }
        )
    return cues


def parse_subtitle(filename: str, content: str) -> list[dict]:
    name = (filename or "").lower()
    if name.endswith(".lrc"):
        return parse_lrc(content)
    if name.endswith(".srt"):
        return parse_srt(content)
    return parse_srt(content) if "-->" in content else parse_lrc(content)


def fmt_time(seconds: float) -> str:
    seconds = max(0.0, float(seconds))
    ms = int(round(seconds * 1000))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def to_srt(cues: list[dict]) -> str:
    out = []
    for i, cue in enumerate(cues, 1):
        lines = [ln for ln in (cue.get("en", ""), cue.get("zh", "")) if ln]
        out.append(str(i))
        out.append(f"{fmt_time(cue.get('start', 0))} --> {fmt_time(cue.get('end', 0))}")
        out.append("\n".join(lines))
        out.append("")
    return "\n".join(out)
