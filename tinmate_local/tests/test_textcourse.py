"""文字课程解析单元测试：分句、中英对照、文档格式与上限。"""
from __future__ import annotations

import io
import sys
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from core import textcourse  # noqa: E402


def make_docx(paragraphs: list[str]) -> bytes:
    body = "".join(
        f"<w:p><w:r><w:t>{text}</w:t></w:r></w:p>" for text in paragraphs
    )
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f"<w:body>{body}</w:body></w:document>"
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("word/document.xml", xml)
    return buf.getvalue()


class ParseTests(unittest.TestCase):
    def test_sentences_and_abbreviation(self):
        raw = (
            "Mr. Smith arrived at 9 a.m. He said, \u201cLet's start.\u201d "
            "The price is 3.14 dollars! Is that OK?"
        )
        parsed = textcourse.parse_text(raw)
        texts = [c["en"] for c in parsed["cues"]]
        self.assertEqual(len(texts), 4)
        self.assertTrue(texts[0].startswith("Mr. Smith"))
        self.assertIn("3.14 dollars!", texts[2])
        self.assertTrue(texts[3].endswith("OK?"))

    def test_bilingual_separator(self):
        raw = "Good morning. | 早上好。\nI am ready. | 我准备好了。"
        parsed = textcourse.parse_text(raw)
        self.assertEqual([c["zh"] for c in parsed["cues"]], ["早上好。", "我准备好了。"])

    def test_alternating_translation(self):
        raw = "How was your weekend?\n周末过得怎么样？\nIt was great."
        parsed = textcourse.parse_text(raw)
        self.assertEqual(len(parsed["cues"]), 2)
        self.assertEqual(parsed["cues"][0]["zh"], "周末过得怎么样？")
        self.assertEqual(parsed["cues"][1]["zh"], "")

    def test_markdown_heading_and_bullets(self):
        raw = "# My Day\nUnit 1 My Day\n- I get up at seven.\n1. I go to school by bus."
        parsed = textcourse.parse_text(raw)
        self.assertEqual(parsed["title"], "My Day")
        self.assertEqual([c["en"] for c in parsed["cues"]],
                         ["I get up at seven.", "I go to school by bus."])

    def test_speaker_labels(self):
        raw = "Tom: Good morning!\nLily: Morning, Tom."
        parsed = textcourse.parse_text(raw)
        self.assertEqual(parsed["cues"][0]["en"], "Good morning!")
        self.assertEqual(parsed["cues"][1]["en"], "Morning, Tom.")

    def test_docx(self):
        blob = make_docx(["The library is quiet.", "We read every afternoon."])
        text, name = textcourse.extract_document("reading.docx", blob)
        self.assertEqual(name, "reading")
        parsed = textcourse.parse_text(text)
        self.assertEqual(len(parsed["cues"]), 2)

    def test_too_many_sentences(self):
        raw = "\n".join(f"This is sentence number {i}." for i in range(80))
        with self.assertRaises(textcourse.TextCourseError):
            textcourse.parse_text(raw)

    def test_empty_and_unsupported(self):
        with self.assertRaises(textcourse.TextCourseError):
            textcourse.parse_text("   ")
        with self.assertRaises(textcourse.TextCourseError):
            textcourse.extract_document("a.pdf", b"%PDF")


if __name__ == "__main__":
    unittest.main()
