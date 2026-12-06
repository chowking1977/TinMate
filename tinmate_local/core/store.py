"""本地 SQLite 数据层：课程、字幕句、生词、学习记录、设置。"""
from __future__ import annotations

import json
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterable

SCHEMA = """
CREATE TABLE IF NOT EXISTS lessons (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    series TEXT DEFAULT '',
    level TEXT DEFAULT '入门',
    intro TEXT DEFAULT '',
    cover TEXT DEFAULT '',
    tags TEXT DEFAULT '[]',
    audio TEXT NOT NULL,
    duration REAL DEFAULT 0,
    peaks TEXT DEFAULT '[]',
    created_at REAL DEFAULT 0,
    favorite INTEGER DEFAULT 0,
    completed INTEGER DEFAULT 0,
    last_cue INTEGER DEFAULT 0,
    listened REAL DEFAULT 0,
    step INTEGER DEFAULT 0,
    best_shadow REAL DEFAULT 0,
    best_dictation REAL DEFAULT 0,
    source TEXT DEFAULT 'import',
    transcript_status TEXT DEFAULT 'pending',
    voicings TEXT DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS cues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lesson_id TEXT NOT NULL,
    idx INTEGER NOT NULL,
    start REAL DEFAULT 0,
    "end" REAL DEFAULT 0,
    en TEXT DEFAULT '',
    zh TEXT DEFAULT '',
    note TEXT DEFAULT '',
    keywords TEXT DEFAULT '[]',
    starred INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_cues_lesson ON cues(lesson_id, idx);
CREATE TABLE IF NOT EXISTS vocab (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    word TEXT NOT NULL UNIQUE,
    phonetic TEXT DEFAULT '',
    pos TEXT DEFAULT '',
    meaning TEXT DEFAULT '',
    sentence TEXT DEFAULT '',
    lesson_id TEXT DEFAULT '',
    lesson_title TEXT DEFAULT '',
    created_at REAL DEFAULT 0,
    reviews INTEGER DEFAULT 0,
    mastery INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    day TEXT NOT NULL,
    seconds REAL DEFAULT 0,
    kind TEXT DEFAULT 'listen',
    lesson_id TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_sessions_day ON sessions(day);
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
);
"""

DEFAULT_SETTINGS = {
    "theme": "light",
    "default_speed": "1",
    "loop_count": "2",
    "loop_gap": "1.2",
    "subtitle_mode": "bilingual",
    "voice": "aria",
    "daily_goal": "20",
    "recent_lesson": "",
    "asr_model": "",
    "seeded": "0",
}


class Store:
    def __init__(self, db_path: Path):
        self.path = Path(db_path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self._conn() as conn:
            conn.executescript(SCHEMA)
            self._migrate(conn)

    @staticmethod
    def _migrate(conn: sqlite3.Connection) -> None:
        """兼容旧数据库：补齐新增列。"""
        cols = {row["name"] for row in conn.execute("PRAGMA table_info(lessons)")}
        for name, ddl in (
            ("best_shadow", "REAL DEFAULT 0"),
            ("best_dictation", "REAL DEFAULT 0"),
            ("voicings", "TEXT DEFAULT '{}'"),
        ):
            if name not in cols:
                conn.execute(f"ALTER TABLE lessons ADD COLUMN {name} {ddl}")

    @contextmanager
    def _conn(self):
        conn = sqlite3.connect(self.path, timeout=15)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        try:
            yield conn
            conn.commit()
        finally:
            conn.close()

    # ---------- settings ----------
    def setting(self, key: str, default: str = "") -> str:
        with self._conn() as conn:
            row = conn.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        if row is None:
            return DEFAULT_SETTINGS.get(key, default)
        return row["value"]

    def set_setting(self, key: str, value: str) -> None:
        with self._conn() as conn:
            conn.execute(
                "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (key, str(value)),
            )

    def all_settings(self) -> dict[str, str]:
        data = dict(DEFAULT_SETTINGS)
        with self._conn() as conn:
            for row in conn.execute("SELECT key,value FROM settings"):
                data[row["key"]] = row["value"]
        return data

    # ---------- lessons ----------
    @staticmethod
    def _lesson_row(row: sqlite3.Row) -> dict[str, Any]:
        data = dict(row)
        for key in ("tags", "peaks"):
            try:
                data[key] = json.loads(data.get(key) or "[]")
            except (ValueError, TypeError):
                data[key] = []
        try:
            data["voicings"] = json.loads(data.get("voicings") or "{}")
        except (ValueError, TypeError):
            data["voicings"] = {}
        total = data.get("duration") or 0
        data["progress"] = 0
        return data

    def list_lessons(self, q: str = "", series: str = "", level: str = "", sort: str = "recent") -> list[dict]:
        sql = "SELECT * FROM lessons WHERE 1=1"
        args: list[Any] = []
        if q:
            sql += " AND (title LIKE ? OR intro LIKE ? OR tags LIKE ?)"
            args += [f"%{q}%", f"%{q}%", f"%{q}%"]
        if series:
            sql += " AND series=?"
            args.append(series)
        if level:
            sql += " AND level=?"
            args.append(level)
        order = {
            "recent": "created_at DESC",
            "title": "title ASC",
            "duration": "duration DESC",
            "progress": "completed ASC, listened DESC",
        }.get(sort, "created_at DESC")
        sql += f" ORDER BY {order}"
        with self._conn() as conn:
            rows = conn.execute(sql, args).fetchall()
            counts = {
                r["lesson_id"]: r["n"]
                for r in conn.execute("SELECT lesson_id, COUNT(*) AS n FROM cues GROUP BY lesson_id")
            }
        out = []
        for row in rows:
            item = self._lesson_row(row)
            item["cue_count"] = counts.get(item["id"], 0)
            out.append(item)
        return out

    def get_lesson(self, lesson_id: str) -> dict | None:
        with self._conn() as conn:
            row = conn.execute("SELECT * FROM lessons WHERE id=?", (lesson_id,)).fetchone()
            if not row:
                return None
            cues = conn.execute(
                'SELECT id,idx,start,"end",en,zh,note,keywords,starred FROM cues WHERE lesson_id=? ORDER BY idx',
                (lesson_id,),
            ).fetchall()
        item = self._lesson_row(row)
        item["cues"] = []
        for cue in cues:
            c = dict(cue)
            try:
                c["keywords"] = json.loads(c.get("keywords") or "[]")
            except (ValueError, TypeError):
                c["keywords"] = []
            item["cues"].append(c)
        item["cue_count"] = len(item["cues"])
        return item

    def add_lesson(self, data: dict, cues: Iterable[dict]) -> dict:
        with self._conn() as conn:
            conn.execute(
                """INSERT INTO lessons
                (id,title,series,level,intro,cover,tags,audio,duration,peaks,created_at,favorite,
                 completed,last_cue,listened,step,source,transcript_status,voicings)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    data["id"], data["title"], data.get("series", ""), data.get("level", "入门"),
                    data.get("intro", ""), data.get("cover", ""), json.dumps(data.get("tags", []), ensure_ascii=False),
                    data["audio"], data.get("duration", 0), json.dumps(data.get("peaks", [])),
                    data.get("created_at", time.time()), data.get("favorite", 0), 0, 0, 0, 0,
                    data.get("source", "import"), data.get("transcript_status", "pending"),
                    json.dumps(data.get("voicings", {}), ensure_ascii=False),
                ),
            )
            self._insert_cues(conn, data["id"], cues)
        return self.get_lesson(data["id"])

    @staticmethod
    def _insert_cues(conn: sqlite3.Connection, lesson_id: str, cues: Iterable[dict]) -> None:
        conn.execute("DELETE FROM cues WHERE lesson_id=?", (lesson_id,))
        rows = []
        for i, cue in enumerate(cues):
            rows.append(
                (
                    lesson_id, i, float(cue.get("start", 0)), float(cue.get("end", 0)),
                    cue.get("en", ""), cue.get("zh", ""), cue.get("note", ""),
                    json.dumps(cue.get("keywords", []), ensure_ascii=False), int(cue.get("starred", 0)),
                )
            )
        conn.executemany(
            'INSERT INTO cues(lesson_id,idx,start,"end",en,zh,note,keywords,starred) VALUES(?,?,?,?,?,?,?,?,?)',
            rows,
        )

    def replace_cues(self, lesson_id: str, cues: Iterable[dict]) -> None:
        with self._conn() as conn:
            self._insert_cues(conn, lesson_id, cues)
            conn.execute("UPDATE lessons SET transcript_status='ready' WHERE id=?", (lesson_id,))

    def update_meta(self, lesson_id: str, fields: dict) -> None:
        allowed = {"title", "series", "level", "intro", "tags", "favorite", "cover", "transcript_status"}
        sets, args = [], []
        for key, value in fields.items():
            if key not in allowed:
                continue
            if key == "tags":
                value = json.dumps(value, ensure_ascii=False)
            sets.append(f"{key}=?")
            args.append(value)
        if not sets:
            return
        with self._conn() as conn:
            conn.execute(f"UPDATE lessons SET {','.join(sets)} WHERE id=?", (*args, lesson_id))

    def update_cue(self, cue_id: int, fields: dict) -> None:
        allowed = {"en", "zh", "note", "starred", "start", "end", "keywords"}
        sets, args = [], []
        for key, value in fields.items():
            if key not in allowed:
                continue
            if key == "keywords":
                value = json.dumps(value, ensure_ascii=False)
            col = '"end"' if key == "end" else key
            sets.append(f"{col}=?")
            args.append(value)
        if not sets:
            return
        with self._conn() as conn:
            conn.execute(f"UPDATE cues SET {','.join(sets)} WHERE id=?", (*args, cue_id))

    def delete_lesson(self, lesson_id: str) -> dict | None:
        lesson = self.get_lesson(lesson_id)
        with self._conn() as conn:
            conn.execute("DELETE FROM cues WHERE lesson_id=?", (lesson_id,))
            conn.execute("DELETE FROM lessons WHERE id=?", (lesson_id,))
            conn.execute("DELETE FROM sessions WHERE lesson_id=?", (lesson_id,))
        return lesson

    def progress(self, lesson_id: str, last_cue: int | None = None, listened_add: float = 0,
                 completed: bool | None = None, step: int | None = None) -> None:
        sets, args = [], []
        if last_cue is not None:
            sets.append("last_cue=?")
            args.append(int(last_cue))
        if listened_add:
            sets.append("listened=listened+?")
            args.append(float(listened_add))
        if completed is not None:
            sets.append("completed=?")
            args.append(1 if completed else 0)
        if step is not None:
            sets.append("step=?")
            args.append(int(step))
        if not sets:
            return
        with self._conn() as conn:
            conn.execute(f"UPDATE lessons SET {','.join(sets)} WHERE id=?", (*args, lesson_id))
        self.set_setting("recent_lesson", lesson_id)

    def set_best(self, lesson_id: str, kind: str, score: float) -> float:
        """记录最佳跟读/听写分数，返回更新后的历史最佳。"""
        field = {"shadow": "best_shadow", "dictation": "best_dictation"}[kind]
        score = round(float(score), 1)
        with self._conn() as conn:
            conn.execute(
                f"UPDATE lessons SET {field}=MAX({field}, ?) WHERE id=?", (score, lesson_id)
            )
            row = conn.execute(f"SELECT {field} FROM lessons WHERE id=?", (lesson_id,)).fetchone()
        return float(row[0]) if row else score

    # ---------- vocab ----------
    def list_vocab(self, q: str = "") -> list[dict]:
        sql = "SELECT * FROM vocab"
        args: list[Any] = []
        if q:
            sql += " WHERE word LIKE ? OR meaning LIKE ?"
            args += [f"%{q}%", f"%{q}%"]
        sql += " ORDER BY created_at DESC"
        with self._conn() as conn:
            return [dict(r) for r in conn.execute(sql, args)]

    def add_vocab(self, data: dict) -> dict:
        word = str(data.get("word", "")).strip()
        if not word:
            raise ValueError("单词不能为空")
        with self._conn() as conn:
            row = conn.execute("SELECT * FROM vocab WHERE word=?", (word,)).fetchone()
            if row:
                return dict(row)
            conn.execute(
                """INSERT INTO vocab(word,phonetic,pos,meaning,sentence,lesson_id,lesson_title,created_at)
                   VALUES(?,?,?,?,?,?,?,?)""",
                (
                    word, data.get("phonetic", ""), data.get("pos", ""), data.get("meaning", ""),
                    data.get("sentence", ""), data.get("lesson_id", ""), data.get("lesson_title", ""), time.time(),
                ),
            )
            row = conn.execute("SELECT * FROM vocab WHERE word=?", (word,)).fetchone()
        return dict(row)

    def review_vocab(self, vocab_id: int, delta_mastery: int = 1) -> dict | None:
        with self._conn() as conn:
            conn.execute(
                "UPDATE vocab SET reviews=reviews+1, mastery=MIN(5, mastery+?) WHERE id=?",
                (delta_mastery, vocab_id),
            )
            row = conn.execute("SELECT * FROM vocab WHERE id=?", (vocab_id,)).fetchone()
        return dict(row) if row else None

    def delete_vocab(self, vocab_id: int) -> None:
        with self._conn() as conn:
            conn.execute("DELETE FROM vocab WHERE id=?", (vocab_id,))

    # ---------- sessions ----------
    def add_session(self, seconds: float, kind: str = "listen", lesson_id: str = "") -> None:
        seconds = max(0.0, min(float(seconds), 3600.0))
        if seconds < 1:
            return
        day = time.strftime("%Y-%m-%d")
        with self._conn() as conn:
            conn.execute(
                "INSERT INTO sessions(day,seconds,kind,lesson_id) VALUES(?,?,?,?)",
                (day, seconds, kind, lesson_id),
            )

    def daily_seconds(self, days: int = 60) -> dict[str, float]:
        start = time.strftime("%Y-%m-%d", time.localtime(time.time() - days * 86400))
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT day, SUM(seconds) AS s FROM sessions WHERE day>=? GROUP BY day", (start,)
            ).fetchall()
        return {r["day"]: round(r["s"], 1) for r in rows}

    def totals(self) -> dict[str, float]:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT COALESCE(SUM(seconds),0) AS total, COUNT(DISTINCT day) AS days FROM sessions"
            ).fetchone()
            kinds = {
                r["kind"]: round(r["s"], 1)
                for r in conn.execute("SELECT kind, SUM(seconds) AS s FROM sessions GROUP BY kind")
            }
            lessons = conn.execute(
                "SELECT COUNT(*) AS total, COALESCE(SUM(completed),0) AS done FROM lessons"
            ).fetchone()
            vocab = conn.execute("SELECT COUNT(*) AS n FROM vocab").fetchone()
        return {
            "total_seconds": round(row["total"], 1),
            "active_days": row["days"],
            "by_kind": kinds,
            "lessons_total": lessons["total"],
            "lessons_done": lessons["done"],
            "vocab_total": vocab["n"],
        }

    # ---------- backup ----------
    def export_all(self) -> dict:
        with self._conn() as conn:
            data = {
                "version": 1,
                "exported_at": time.strftime("%Y-%m-%d %H:%M:%S"),
                "lessons": [dict(r) for r in conn.execute("SELECT * FROM lessons")],
                "cues": [dict(r) for r in conn.execute("SELECT * FROM cues")],
                "vocab": [dict(r) for r in conn.execute("SELECT * FROM vocab")],
                "sessions": [dict(r) for r in conn.execute("SELECT * FROM sessions")],
                "settings": dict(DEFAULT_SETTINGS) | {
                    r["key"]: r["value"] for r in conn.execute("SELECT key,value FROM settings")
                },
            }
        return data
