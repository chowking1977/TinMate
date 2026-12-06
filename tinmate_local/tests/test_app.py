"""端到端 API 测试：课程、字幕、识别、评分、统计、备份。"""
from __future__ import annotations

import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
os.environ["TINGMATE_DATA"] = tempfile.mkdtemp(prefix="tingmate_test_")

import app as appmod  # noqa: E402

appmod.seed_demo()
CLIENT = appmod.app.test_client()


def json_of(resp):
    return json.loads(resp.data.decode("utf-8"))


class ApiTests(unittest.TestCase):
    def test_01_seed_and_overview(self):
        resp = CLIENT.get("/api/overview")
        self.assertEqual(resp.status_code, 200)
        data = json_of(resp)
        self.assertEqual(data["totals"]["lessons_total"], 8)
        self.assertEqual(len(data["recent"]), 6)
        self.assertTrue(data["recommend"]["id"].startswith("demo"))
        self.assertTrue(data["asr"]["available"])

    def test_02_lesson_detail(self):
        resp = CLIENT.get("/api/lesson/demo01")
        self.assertEqual(resp.status_code, 200)
        data = json_of(resp)
        self.assertEqual(len(data["lesson"]["cues"]), 8)
        cue = data["lesson"]["cues"][0]
        self.assertTrue(cue["en"])
        self.assertTrue(cue["zh"])
        self.assertIn("连读", cue["note"])
        self.assertTrue(data["lesson"]["peaks"])
        self.assertEqual(data["audio_url"], "/media/demo01_aria.mp3")
        self.assertEqual(data["lesson"]["voice"], "aria")
        self.assertEqual(len(data["lesson"]["voice_options"]), 6)

    def test_02b_voice_switch(self):
        voices = json_of(CLIENT.get("/api/voices"))
        self.assertEqual(len(voices["voices"]), 6)
        self.assertEqual(voices["default"], "aria")
        base = json_of(CLIENT.get("/api/lesson/demo01?voice=aria"))["lesson"]
        guy = json_of(CLIENT.get("/api/lesson/demo01?voice=guy"))["lesson"]
        self.assertEqual(guy["voice"], "guy")
        self.assertNotEqual(base["audio"], guy["audio"])
        self.assertTrue(guy["audio"].endswith("_guy.mp3"))
        self.assertNotEqual(base["cues"][0]["end"], guy["cues"][0]["end"])
        self.assertEqual(len(guy["cues"]), 8)
        bad = json_of(CLIENT.get("/api/lesson/demo01?voice=nobody"))["lesson"]
        self.assertEqual(bad["voice"], "aria")
        saved = json_of(CLIENT.post("/api/settings", json={"voice": "ryan"}))
        self.assertEqual(saved["settings"]["voice"], "ryan")
        default = json_of(CLIENT.get("/api/lesson/demo01"))["lesson"]
        self.assertEqual(default["voice"], "ryan")
        CLIENT.post("/api/settings", json={"voice": "aria"})
        CLIENT.post("/api/settings", json={"voice": "hacker"})
        self.assertEqual(json_of(CLIENT.get("/api/settings"))["settings"]["voice"], "aria")

    def test_03_progress_and_stats(self):
        before = json_of(CLIENT.get("/api/stats"))
        CLIENT.post("/api/lesson/demo01/progress", json={"last_cue": 3, "listened_add": 65, "step": 2})
        CLIENT.post("/api/session", json={"seconds": 30, "kind": "shadow", "lesson_id": "demo01"})
        after = json_of(CLIENT.get("/api/stats"))
        self.assertGreater(after["totals"]["total_seconds"], before["totals"]["total_seconds"])
        self.assertGreaterEqual(after["totals"]["active_days"], 1)
        self.assertGreater(after["daily"][time.strftime("%Y-%m-%d")], 0)
        lesson = json_of(CLIENT.get("/api/lesson/demo01"))["lesson"]
        self.assertEqual(lesson["last_cue"], 3)
        self.assertAlmostEqual(lesson["listened"], 65, places=0)

    def test_04_vocab_and_dict(self):
        add = CLIENT.post("/api/vocab", json={"word": "latte", "meaning": "拿铁", "sentence": "Could I have a medium latte"})
        self.assertEqual(add.status_code, 200)
        vid = json_of(add)["vocab"]["id"]
        listing = json_of(CLIENT.get("/api/vocab"))["vocab"]
        self.assertTrue(any(v["word"] == "latte" for v in listing))
        review = json_of(CLIENT.post(f"/api/vocab/{vid}/review", json={"delta": 1}))["vocab"]
        self.assertEqual(review["reviews"], 1)
        self.assertEqual(review["mastery"], 1)
        entry = json_of(CLIENT.get("/api/dict/latte"))
        self.assertTrue(entry["found"])
        self.assertEqual(entry["phonetic"], "ˈlɑːteɪ")
        self.assertEqual(json_of(CLIENT.get("/api/dict/unknownword"))["found"], False)
        dup = json_of(CLIENT.post("/api/vocab", json={"word": "latte"}))["vocab"]
        self.assertEqual(dup["meaning"], "拿铁")
        CLIENT.delete(f"/api/vocab/{vid}")

    def test_05_import_with_subtitle(self):
        srt = (
            "1\n00:00:01,000 --> 00:00:03,000\nHello, nice to meet you.\n你好，很高兴认识你。\n\n"
            "2\n00:00:03,500 --> 00:00:06,000\nI work in marketing.\n我做市场营销。\n"
        )
        audio = (ROOT / "demo_data" / "audio" / "demo01_aria.mp3").read_bytes()
        resp = CLIENT.post(
            "/api/lessons/import",
            data={
                "audio": (io.BytesIO(audio), "sample.mp3"),
                "subtitle": (io.BytesIO(srt.encode("utf-8")), "sample.srt"),
                "title": "导入测试课",
                "series": "测试系列",
                "level": "进阶",
                "intro": "用于自动化测试",
            },
            content_type="multipart/form-data",
        )
        self.assertEqual(resp.status_code, 200)
        data = json_of(resp)
        self.assertTrue(data["has_subtitle"])
        lesson = data["lesson"]
        self.assertEqual(len(lesson["cues"]), 2)
        self.assertEqual(lesson["cues"][1]["en"], "I work in marketing.")
        self.assertEqual(lesson["cues"][1]["zh"], "我做市场营销。")
        listing = json_of(CLIENT.get("/api/lessons?q=导入测试"))["lessons"]
        self.assertEqual(len(listing), 1)
        self.assertGreater(listing[0]["duration"], 0)

    def test_06_import_rejects_bad_format(self):
        resp = CLIENT.post(
            "/api/lessons/import",
            data={"audio": (io.BytesIO(b"fake"), "bad.txt")},
            content_type="multipart/form-data",
        )
        self.assertEqual(resp.status_code, 400)
        self.assertIn("不支持的音频格式", json_of(resp)["error"])

    def test_07_asr_generate(self):
        audio = (ROOT / "demo_data" / "audio" / "demo06_aria.mp3").read_bytes()
        resp = CLIENT.post(
            "/api/lessons/import",
            data={"audio": (io.BytesIO(audio), "asr.mp3"), "title": "识别测试课"},
            content_type="multipart/form-data",
        )
        lesson_id = json_of(resp)["lesson"]["id"]
        job = json_of(CLIENT.post(f"/api/lesson/{lesson_id}/generate"))["job"]
        status = {}
        for _ in range(150):
            status = json_of(CLIENT.get(f"/api/jobs/{job}"))
            if status["status"] in ("done", "failed"):
                break
            time.sleep(1)
        self.assertEqual(status["status"], "done", status.get("message"))
        lesson = json_of(CLIENT.get(f"/api/lesson/{lesson_id}"))["lesson"]
        self.assertGreaterEqual(len(lesson["cues"]), 3)
        self.assertTrue(all(c["en"] for c in lesson["cues"]))
        self.assertEqual(lesson["transcript_status"], "ready")

    def test_08_srt_export(self):
        resp = CLIENT.get("/api/lesson/demo01/srt")
        self.assertEqual(resp.status_code, 200)
        text = resp.data.decode("utf-8-sig")
        self.assertIn("-->", text)
        self.assertIn("filename*=UTF-8''", resp.headers.get("Content-Disposition", ""))
        self.assertIn("同学们早上好，欢迎来到七年级的第一天。", text)

    def test_09_shadow_scoring(self):
        detail = json_of(CLIENT.get("/api/lesson/demo01"))["lesson"]
        cue = detail["cues"][1]
        src = appmod.MEDIA_DIR / detail["audio"]
        out = Path(tempfile.mkdtemp()) / "cut.wav"
        subprocess.run(
            [appmod.media.ffmpeg_exe(), "-hide_banner", "-loglevel", "error", "-y", "-i", str(src),
             "-ss", str(cue["start"]), "-to", str(cue["end"]), str(out)],
            check=True,
        )
        resp = CLIENT.post(
            "/api/shadow",
            data={
                "audio": (io.BytesIO(out.read_bytes()), "rec.wav"),
                "target": cue["en"],
                "lesson_id": "demo01",
                "cue_id": str(cue["id"]),
            },
            content_type="multipart/form-data",
        )
        self.assertEqual(resp.status_code, 200)
        result = json_of(resp)
        self.assertTrue(result["ok"])
        self.assertGreater(result["score"], 30)
        self.assertTrue(result["heard"])
        self.assertIn("accuracy", result)

    def test_09a_dictation_exact_and_close(self):
        exact = CLIENT.post(
            "/api/dictation",
            json={"lesson_id": "demo01", "target": "medium latte", "answer": "medium latte", "seconds": 6},
        )
        self.assertEqual(exact.status_code, 200)
        data = json_of(exact)
        self.assertEqual(data["score"], 100)
        self.assertEqual(data["correct"], 2)
        self.assertEqual(data["best"], 100)

        close = json_of(CLIENT.post(
            "/api/dictation",
            json={"lesson_id": "demo01", "target": "medium latte", "answer": "medium late"},
        ))
        self.assertEqual(close["close"], 1)
        self.assertEqual(close["score"], 80)

        empty = json_of(CLIENT.post(
            "/api/dictation",
            json={"lesson_id": "demo01", "target": "medium latte", "answer": ""},
        ))
        self.assertEqual(empty["score"], 0)

        lesson = json_of(CLIENT.get("/api/lesson/demo01"))["lesson"]
        self.assertEqual(lesson["best_dictation"], 100)

    def test_09b_full_review(self):
        lesson = json_of(CLIENT.get("/api/lesson/demo01"))["lesson"]
        src = appmod.MEDIA_DIR / lesson["audio"]
        cues = [c["en"] for c in lesson["cues"]]
        resp = CLIENT.post(
            "/api/shadow",
            data={
                "audio": (io.BytesIO(src.read_bytes()), "full.mp3"),
                "target": " ".join(cues),
                "lesson_id": "demo01",
                "mode": "full",
                "cues": json.dumps(cues, ensure_ascii=False),
            },
            content_type="multipart/form-data",
        )
        self.assertEqual(resp.status_code, 200)
        result = json_of(resp)
        self.assertTrue(result["ok"])
        self.assertGreater(result["score"], 30)
        self.assertEqual(len(result["cue_coverage"]), 8)
        self.assertGreater(result["best"], 0)
        self.assertIn("word_feedback", result)
        self.assertEqual(result["mode"], "full")

    def test_10_media_range(self):
        resp = CLIENT.get("/media/demo01_aria.mp3", headers={"Range": "bytes=0-1023"})
        self.assertEqual(resp.status_code, 206)
        self.assertEqual(len(resp.data), 1024)

    def test_11_backup_restore(self):
        resp = CLIENT.get("/api/backup")
        self.assertEqual(resp.status_code, 200)
        payload = resp.data
        self.assertIn("lessons", json.loads(payload.decode("utf-8")))

        restored = CLIENT.post(
            "/api/restore",
            data={"backup": (io.BytesIO(payload), "backup.json")},
            content_type="multipart/form-data",
        )
        self.assertEqual(restored.status_code, 200)
        overview = json_of(CLIENT.get("/api/overview"))
        self.assertGreaterEqual(overview["totals"]["lessons_total"], 8)

    def test_12_reset_all_reseeds(self):
        resp = CLIENT.post("/api/reset", json={"scope": "all"})
        self.assertEqual(resp.status_code, 200)
        data = json_of(resp)
        self.assertTrue(data["ok"])
        overview = json_of(CLIENT.get("/api/overview"))
        self.assertEqual(overview["totals"]["lessons_total"], 8)
        self.assertEqual(overview["totals"]["vocab_total"], 0)

    def test_13_settings_roundtrip(self):
        saved = json_of(CLIENT.post("/api/settings", json={"daily_goal": "25", "loop_count": "3"}))
        self.assertEqual(saved["settings"]["daily_goal"], "25")
        self.assertEqual(saved["settings"]["loop_count"], "3")
        settings = json_of(CLIENT.get("/api/settings"))
        self.assertIn("data_dir", settings)

    def test_14_static_and_index(self):
        page = CLIENT.get("/")
        self.assertEqual(page.status_code, 200)
        html = page.data.decode("utf-8")
        self.assertIn("TingMate Local", html)
        for asset in ("/static/css/app.css", "/static/js/core.js", "/static/js/pages.js", "/static/js/study.js"):
            self.assertEqual(CLIENT.get(asset).status_code, 200, asset)

    def test_14b_text_course_validation(self):
        empty = CLIENT.post("/api/lessons/from-text", json={"text": "   "})
        self.assertEqual(empty.status_code, 400)
        bad_doc = CLIENT.post(
            "/api/lessons/from-text",
            data={"document": (io.BytesIO(b"%PDF-1.4"), "notes.pdf")},
            content_type="multipart/form-data",
        )
        self.assertEqual(bad_doc.status_code, 400)
        long_text = "\n".join(f"This is sentence number {i}." for i in range(80))
        too_many = CLIENT.post("/api/lessons/from-text", json={"text": long_text})
        self.assertEqual(too_many.status_code, 400)
        voices = json_of(CLIENT.get("/api/voices"))
        self.assertEqual(len(voices["voices"]), 6)


if __name__ == "__main__":
    unittest.main(verbosity=2)
