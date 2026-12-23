"""SQLite storage: transcription history and the download cache index."""
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager

from . import config

_lock = threading.Lock()

SCHEMA = """
CREATE TABLE IF NOT EXISTS transcripts (
    id TEXT PRIMARY KEY,
    source_url TEXT,
    platform TEXT,
    title TEXT,
    thumbnail TEXT,
    duration REAL,
    language TEXT,
    text TEXT NOT NULL,
    segments TEXT,
    created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_transcripts_url ON transcripts(source_url);
CREATE TABLE IF NOT EXISTS media_cache (
    cache_key TEXT PRIMARY KEY,
    path TEXT NOT NULL,
    title TEXT,
    created_at REAL NOT NULL
);
"""


@contextmanager
def connect():
    with _lock:
        conn = sqlite3.connect(config.DB_PATH)
        conn.row_factory = sqlite3.Row
        try:
            yield conn
            conn.commit()
        finally:
            conn.close()


def init():
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    with connect() as c:
        c.executescript(SCHEMA)
        if "engine" not in {r["name"] for r in c.execute("PRAGMA table_info(transcripts)")}:
            c.execute("ALTER TABLE transcripts ADD COLUMN engine TEXT")  # added later; older rows are plain Whisper


def add_transcript(**fields) -> dict:
    row = {"id": uuid.uuid4().hex, "created_at": time.time(), **fields}
    cols = ",".join(row)
    with connect() as c:
        c.execute(f"INSERT INTO transcripts ({cols}) VALUES ({','.join('?' * len(row))})", list(row.values()))
    return row


def list_transcripts(limit: int = 100) -> list[dict]:
    with connect() as c:
        rows = c.execute(
            "SELECT id, source_url, platform, title, thumbnail, duration, language, engine, created_at,"
            " substr(text, 1, 200) AS preview FROM transcripts ORDER BY created_at DESC LIMIT ?",
            (limit,),
        ).fetchall()
    return [dict(r) for r in rows]


def get_transcript(tid: str) -> dict | None:
    with connect() as c:
        r = c.execute("SELECT * FROM transcripts WHERE id = ?", (tid,)).fetchone()
    return dict(r) if r else None


def find_transcript_by_url(url: str) -> dict | None:
    with connect() as c:
        r = c.execute(
            "SELECT * FROM transcripts WHERE source_url = ? ORDER BY created_at DESC LIMIT 1", (url,)
        ).fetchone()
    return dict(r) if r else None


def delete_transcript(tid: str) -> bool:
    with connect() as c:
        return c.execute("DELETE FROM transcripts WHERE id = ?", (tid,)).rowcount > 0


def cache_get(key: str) -> dict | None:
    with connect() as c:
        r = c.execute("SELECT * FROM media_cache WHERE cache_key = ?", (key,)).fetchone()
    return dict(r) if r else None


def cache_put(key: str, path: str, title: str | None):
    with connect() as c:
        c.execute(
            "INSERT OR REPLACE INTO media_cache VALUES (?, ?, ?, ?)", (key, path, title, time.time())
        )


def cache_delete(key: str):
    with connect() as c:
        c.execute("DELETE FROM media_cache WHERE cache_key = ?", (key,))
