"""本地词典：内置常用词 + 演示课关键词，支持简单词形还原。"""
from __future__ import annotations

import json
import sys
from pathlib import Path

RES_DIR = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent.parent))
BASE: dict[str, dict] = {}
DEMO: dict[str, dict] = {}
_LOADED = False


def _norm(word: str) -> str:
    return " ".join(str(word or "").lower().replace("’", "'").split())


def _load_base() -> None:
    global _LOADED
    if _LOADED:
        return
    _LOADED = True
    path = RES_DIR / "static" / "dict.json"
    if path.exists():
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        for word, entry in data.items():
            BASE[_norm(word)] = entry


def load_demo_words(seed_file: Path) -> None:
    _load_base()
    if not seed_file.exists():
        return
    data = json.loads(seed_file.read_text(encoding="utf-8-sig"))
    for lesson in data.get("lessons", []):
        for cue in lesson.get("cues", []):
            for kw in cue.get("keywords", []):
                word = _norm(kw.get("word"))
                if word:
                    DEMO[word] = {
                        "phonetic": kw.get("phonetic", ""),
                        "pos": kw.get("pos", ""),
                        "meaning": kw.get("meaning", ""),
                    }


def _variants(word: str) -> list[str]:
    out = [word]
    if word.endswith("ies") and len(word) > 3:
        out.append(word[:-3] + "y")
    if word.endswith("es"):
        out.append(word[:-2])
    if word.endswith("s"):
        out.append(word[:-1])
    if word.endswith("ed"):
        out.append(word[:-2])
        out.append(word[:-1])
    if word.endswith("ing"):
        out.append(word[:-3])
        out.append(word[:-3] + "e")
    return out


def lookup(word: str) -> dict:
    _load_base()
    key = _norm(word)
    for candidate in _variants(key):
        if candidate in DEMO:
            return {"word": word, "found": True, **DEMO[candidate]}
        if candidate in BASE:
            return {"word": word, "found": True, **BASE[candidate]}
    return {"word": word, "found": False, "phonetic": "", "pos": "", "meaning": ""}
