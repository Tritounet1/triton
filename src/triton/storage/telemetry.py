import json
import sqlite3
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

from triton.paths import ROOT_DIR

DB_FILE = ROOT_DIR / "logs" / "telemetry.db"
DEFAULT_RETENTION_DAYS = 30
MAX_PAYLOAD_CHARS = 2_000_000
PRUNE_EVERY = 500

ERROR_LEVELS = ("warning", "error")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at REAL NOT NULL,
    ended_at REAL,
    duration_ms REAL,
    kind TEXT NOT NULL,
    level TEXT NOT NULL,
    name TEXT,
    status TEXT,
    session_id TEXT,
    turn_id TEXT,
    request_id TEXT,
    project_id TEXT,
    message TEXT,
    data TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS payloads (
    event_id INTEGER PRIMARY KEY,
    request TEXT,
    response TEXT
);
CREATE INDEX IF NOT EXISTS events_started ON events(started_at);
CREATE INDEX IF NOT EXISTS events_session ON events(session_id, started_at);
CREATE INDEX IF NOT EXISTS events_turn ON events(turn_id);
CREATE INDEX IF NOT EXISTS events_request ON events(request_id);
CREATE INDEX IF NOT EXISTS events_kind ON events(kind, started_at);
CREATE INDEX IF NOT EXISTS events_level ON events(level, started_at);
"""

_lock = threading.RLock()
_connection: sqlite3.Connection | None = None
_connection_path: Path | None = None
_inserts = 0
_retention_days = DEFAULT_RETENTION_DAYS


@dataclass(frozen=True)
class EventFilter:
    since: float | None = None
    until: float | None = None
    kinds: tuple[str, ...] = ()
    levels: tuple[str, ...] = ()
    session_id: str | None = None
    turn_id: str | None = None
    request_id: str | None = None
    query: str | None = None
    before_id: int | None = None


def _connect() -> sqlite3.Connection:
    global _connection, _connection_path
    if _connection is not None and _connection_path == DB_FILE:
        return _connection
    if _connection is not None:
        _connection.close()
    DB_FILE.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(DB_FILE, check_same_thread=False, timeout=5)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA journal_mode=WAL")
    connection.execute("PRAGMA synchronous=NORMAL")
    connection.executescript(_SCHEMA)
    _connection = connection
    _connection_path = DB_FILE
    return connection


@contextmanager
def _db() -> Iterator[sqlite3.Connection]:
    with _lock:
        connection = _connect()
        with connection:
            yield connection


def close() -> None:
    global _connection, _connection_path
    with _lock:
        if _connection is not None:
            _connection.close()
        _connection = None
        _connection_path = None


def set_retention_days(days: int) -> None:
    global _retention_days
    _retention_days = max(1, days)


def _dump(value: object, limit: int | None = None) -> str:
    text = json.dumps(value, ensure_ascii=False, default=str)
    if limit is not None and len(text) > limit:
        return json.dumps(
            {"truncated": True, "chars": len(text), "head": text[:limit]}, ensure_ascii=False
        )
    return text


def _duration_ms(started_at: float, ended_at: float | None) -> float | None:
    return None if ended_at is None else round((ended_at - started_at) * 1000, 3)


def record(
    kind: str,
    *,
    level: str = "info",
    started_at: float | None = None,
    ended_at: float | None = None,
    in_progress: bool = False,
    name: str | None = None,
    status: str | None = None,
    session_id: str | None = None,
    turn_id: str | None = None,
    request_id: str | None = None,
    project_id: str | None = None,
    message: str | None = None,
    data: dict[str, object] | None = None,
    request_payload: object = None,
    response_payload: object = None,
) -> int | None:
    global _inserts
    now = time.time()
    start = started_at if started_at is not None else now
    end = None if in_progress else (ended_at if ended_at is not None else now)
    try:
        with _db() as db:
            cursor = db.execute(
                "INSERT INTO events (started_at, ended_at, duration_ms, kind, level, name, status,"
                " session_id, turn_id, request_id, project_id, message, data)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    start,
                    end,
                    _duration_ms(start, end),
                    kind,
                    level,
                    name,
                    status,
                    session_id,
                    turn_id,
                    request_id,
                    project_id,
                    message,
                    _dump(data or {}),
                ),
            )
            event_id = cursor.lastrowid
            if event_id is not None and (
                request_payload is not None or response_payload is not None
            ):
                _write_payload(db, event_id, request_payload, response_payload)
            _inserts += 1
            if _inserts % PRUNE_EVERY == 0:
                _prune(db)
            return event_id
    except sqlite3.Error:
        return None


def _write_payload(
    db: sqlite3.Connection, event_id: int, request_payload: object, response_payload: object
) -> None:
    db.execute(
        "INSERT INTO payloads (event_id, request, response) VALUES (?, ?, ?)"
        " ON CONFLICT(event_id) DO UPDATE SET"
        " request = COALESCE(excluded.request, payloads.request),"
        " response = COALESCE(excluded.response, payloads.response)",
        (
            event_id,
            None if request_payload is None else _dump(request_payload, MAX_PAYLOAD_CHARS),
            None if response_payload is None else _dump(response_payload, MAX_PAYLOAD_CHARS),
        ),
    )


def finish(
    event_id: int | None,
    *,
    level: str | None = None,
    name: str | None = None,
    status: str | None = None,
    message: str | None = None,
    data: dict[str, object] | None = None,
    ended_at: float | None = None,
    request_payload: object = None,
    response_payload: object = None,
) -> None:
    if event_id is None:
        return
    end = ended_at if ended_at is not None else time.time()
    try:
        with _db() as db:
            row = db.execute(
                "SELECT started_at, data FROM events WHERE id = ?", (event_id,)
            ).fetchone()
            if row is None:
                return
            merged = {**json.loads(row["data"]), **(data or {})}
            db.execute(
                "UPDATE events SET ended_at = ?, duration_ms = ?, level = COALESCE(?, level),"
                " name = COALESCE(?, name), status = COALESCE(?, status),"
                " message = COALESCE(?, message), data = ? WHERE id = ?",
                (
                    end,
                    _duration_ms(row["started_at"], end),
                    level,
                    name,
                    status,
                    message,
                    _dump(merged),
                    event_id,
                ),
            )
            if request_payload is not None or response_payload is not None:
                _write_payload(db, event_id, request_payload, response_payload)
    except sqlite3.Error:
        return


def _prune(db: sqlite3.Connection) -> None:
    cutoff = time.time() - _retention_days * 86400
    db.execute(
        "DELETE FROM payloads WHERE event_id IN (SELECT id FROM events WHERE started_at < ?)",
        (cutoff,),
    )
    db.execute("DELETE FROM events WHERE started_at < ?", (cutoff,))


def prune() -> None:
    try:
        with _db() as db:
            _prune(db)
    except sqlite3.Error:
        return


def clear() -> None:
    with _db() as db:
        db.execute("DELETE FROM payloads")
        db.execute("DELETE FROM events")


def mark_interrupted(before: float) -> None:
    try:
        with _db() as db:
            db.execute(
                "UPDATE events SET status = 'interrupted', level = 'warning',"
                " message = COALESCE(message, 'interrompu par un redémarrage du serveur')"
                " WHERE ended_at IS NULL AND started_at < ?",
                (before,),
            )
            db.execute(
                "UPDATE events SET ended_at = started_at, duration_ms = NULL"
                " WHERE ended_at IS NULL AND status = 'interrupted'"
            )
    except sqlite3.Error:
        return


def _row(row: sqlite3.Row) -> dict[str, object]:
    return {
        "id": row["id"],
        "started_at": row["started_at"],
        "ended_at": row["ended_at"],
        "duration_ms": row["duration_ms"],
        "kind": row["kind"],
        "level": row["level"],
        "name": row["name"],
        "status": row["status"],
        "session_id": row["session_id"],
        "turn_id": row["turn_id"],
        "request_id": row["request_id"],
        "project_id": row["project_id"],
        "message": row["message"],
        "data": json.loads(row["data"]),
        "has_payload": bool(row["has_payload"]),
    }


def _where(f: EventFilter) -> tuple[str, list[object]]:
    clauses: list[str] = []
    params: list[object] = []
    if f.since is not None:
        clauses.append("(e.started_at >= ? OR e.ended_at IS NULL)")
        params.append(f.since)
    if f.until is not None:
        clauses.append("e.started_at <= ?")
        params.append(f.until)
    if f.kinds:
        clauses.append(f"e.kind IN ({','.join('?' * len(f.kinds))})")
        params.extend(f.kinds)
    if f.levels:
        clauses.append(f"e.level IN ({','.join('?' * len(f.levels))})")
        params.extend(f.levels)
    for column, value in (
        ("session_id", f.session_id),
        ("turn_id", f.turn_id),
        ("request_id", f.request_id),
    ):
        if value:
            clauses.append(f"e.{column} = ?")
            params.append(value)
    if f.query:
        like = f"%{f.query}%"
        clauses.append(
            "(e.name LIKE ? OR e.message LIKE ? OR e.status LIKE ? OR e.data LIKE ?"
            " OR e.session_id = ? OR e.turn_id = ? OR e.request_id = ?)"
        )
        params.extend([like, like, like, like, f.query, f.query, f.query])
    if f.before_id is not None:
        clauses.append("e.id < ?")
        params.append(f.before_id)
    return (" WHERE " + " AND ".join(clauses)) if clauses else "", params


_SELECT = (
    "SELECT e.*, EXISTS(SELECT 1 FROM payloads p WHERE p.event_id = e.id) AS has_payload"
    " FROM events e"
)


def query_events(f: EventFilter, limit: int = 200) -> list[dict[str, object]]:
    where, params = _where(f)
    with _db() as db:
        rows = db.execute(
            f"{_SELECT}{where} ORDER BY e.id DESC LIMIT ?", [*params, limit]
        ).fetchall()
    return [_row(row) for row in rows]


def get_event(event_id: int) -> dict[str, object] | None:
    with _db() as db:
        row = db.execute(f"{_SELECT} WHERE e.id = ?", (event_id,)).fetchone()
        if row is None:
            return None
        payload = db.execute(
            "SELECT request, response FROM payloads WHERE event_id = ?", (event_id,)
        ).fetchone()
    event = _row(row)
    event["payload"] = (
        None
        if payload is None
        else {
            "request": None if payload["request"] is None else json.loads(payload["request"]),
            "response": None if payload["response"] is None else json.loads(payload["response"]),
        }
    )
    return event


def session_events(session_id: str, since: float | None = None) -> list[dict[str, object]]:
    where, params = _where(EventFilter(session_id=session_id, since=since))
    with _db() as db:
        rows = db.execute(f"{_SELECT}{where} ORDER BY e.started_at, e.id", params).fetchall()
    return [_row(row) for row in rows]


def turn_requests(turn_request_ids: list[str]) -> list[dict[str, object]]:
    if not turn_request_ids:
        return []
    marks = ",".join("?" * len(turn_request_ids))
    with _db() as db:
        rows = db.execute(
            f"{_SELECT} WHERE e.kind = 'http_request' AND e.request_id IN ({marks})",
            turn_request_ids,
        ).fetchall()
    return [_row(row) for row in rows]


def rows_since(since: float) -> list[sqlite3.Row]:
    with _db() as db:
        return db.execute(
            "SELECT id, started_at, ended_at, duration_ms, kind, level, name, status, session_id,"
            " project_id, data FROM events WHERE started_at >= ? OR ended_at IS NULL"
            " ORDER BY started_at",
            (since,),
        ).fetchall()


def session_rows(since: float) -> list[sqlite3.Row]:
    with _db() as db:
        return db.execute(
            "SELECT session_id, project_id, kind, level, status, started_at, ended_at,"
            " duration_ms, data FROM events"
            " WHERE session_id IS NOT NULL AND (started_at >= ? OR ended_at IS NULL)"
            " ORDER BY started_at",
            (since,),
        ).fetchall()


def storage_info() -> dict[str, object]:
    with _db() as db:
        count = db.execute("SELECT COUNT(*) FROM events").fetchone()[0]
        oldest = db.execute("SELECT MIN(started_at) FROM events").fetchone()[0]
    size = sum(
        path.stat().st_size
        for path in (DB_FILE, DB_FILE.with_name(DB_FILE.name + "-wal"))
        if path.exists()
    )
    return {"events": count, "oldest": oldest, "bytes": size}
