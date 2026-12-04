import json
import logging
import re
import threading
import time
import traceback
import uuid
from collections import defaultdict
from collections.abc import Awaitable, Callable, MutableMapping
from typing import Any

import anyio
from anyio.to_thread import run_sync
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from triton.api import state
from triton.storage import telemetry
from triton.storage.projects import load_projects
from triton.storage.sessions import load_title
from triton.storage.settings import (
    load_telemetry_capture_payloads,
    load_telemetry_retention_days,
    save_telemetry_capture_payloads,
    save_telemetry_retention_days,
)

router = APIRouter()

Scope = MutableMapping[str, Any]
Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]
ASGIApp = Callable[[Scope, Receive, Send], Awaitable[None]]

SKIPPED_PREFIXES = ("/assets/", "/telemetry", "/health", "/favicon")
STATIC_FILE = re.compile(r"\.(png|jpe?g|gif|svg|ico|webp|css|js|map|woff2?|ttf|txt|webmanifest)$")
STATIC_CONTENT_TYPES = ("text/html", "text/css", "image/", "font/", "application/javascript")
SENSITIVE_QUERY_KEYS = re.compile(r"(token|key|secret|password|auth)", re.IGNORECASE)
SESSION_IN_PATH = re.compile(r"/sessions/([A-Za-z0-9_-]+)")
MAX_ERROR_BODY = 4000

PERIODS = {"1h": 3600, "6h": 6 * 3600, "24h": 86400, "7d": 7 * 86400, "30d": 30 * 86400}
BUCKETS = 48


def _redacted_query(raw: bytes) -> str:
    parts = []
    for pair in raw.decode("latin-1").split("&"):
        if not pair:
            continue
        key, _, value = pair.partition("=")
        parts.append(f"{key}=***" if SENSITIVE_QUERY_KEYS.search(key) else f"{key}={value}")
    return "&".join(parts)


def _header(headers: list[tuple[bytes, bytes]], name: bytes) -> str:
    for key, value in headers:
        if key.lower() == name:
            return value.decode("latin-1")
    return ""


class TelemetryMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        request_id = uuid.uuid4().hex[:16]
        scope.setdefault("state", {})["request_id"] = request_id
        path: str = scope.get("path", "")
        method: str = scope.get("method", "GET")
        skipped = (
            method == "OPTIONS"
            or path.startswith(SKIPPED_PREFIXES)
            or (
                method in ("GET", "HEAD")
                and (STATIC_FILE.search(path) is not None or state.is_web_page_path(path))
            )
        )
        started_at = time.time()
        clock = time.perf_counter()
        response: dict[str, Any] = {
            "status": None,
            "content_type": "",
            "ttfb": None,
            "bytes": 0,
            "body": bytearray(),
            "event_id": None,
        }
        request_headers: list[tuple[bytes, bytes]] = scope.get("headers", [])

        async def send_wrapper(message: Message) -> None:
            if message["type"] == "http.response.start":
                response["status"] = message["status"]
                headers = list(message.get("headers", []))
                headers.append((b"x-request-id", request_id.encode()))
                message["headers"] = headers
                response["content_type"] = _header(headers, b"content-type")
                response["ttfb"] = time.perf_counter() - clock
                if not skipped and "text/event-stream" in response["content_type"]:
                    response["event_id"] = await run_sync(
                        lambda: telemetry.record(
                            "http_request",
                            in_progress=True,
                            started_at=started_at,
                            name=f"{method} {path}",
                            status=str(message["status"]),
                            request_id=request_id,
                            session_id=_session_from_path(path),
                            data=_request_data(scope, request_headers, response),
                        )
                    )
            elif message["type"] == "http.response.body":
                body: bytes = message.get("body", b"")
                response["bytes"] += len(body)
                status = response["status"] or 0
                if status >= 400 and len(response["body"]) < MAX_ERROR_BODY:
                    response["body"] += body[: MAX_ERROR_BODY - len(response["body"])]
            await send(message)

        error: BaseException | None = None
        error_trace: str | None = None
        disconnected = False
        try:
            await self.app(scope, receive, send_wrapper)
        except anyio.get_cancelled_exc_class() as exc:
            error = exc
            disconnected = True
            raise
        except BaseException as exc:
            error = exc
            error_trace = traceback.format_exc()
            raise
        finally:
            if not skipped:
                with anyio.CancelScope(shield=True):
                    await run_sync(
                        lambda: _finish_request(
                            scope,
                            request_headers,
                            response,
                            started_at,
                            error,
                            error_trace,
                            disconnected,
                        )
                    )


def _session_from_path(path: str) -> str | None:
    match = SESSION_IN_PATH.search(path)
    return match.group(1) if match else None


def _route_template(scope: Scope) -> str | None:
    route = scope.get("route")
    template = getattr(route, "path_format", None) or getattr(route, "path", None)
    return template if isinstance(template, str) else None


def _request_data(
    scope: Scope, headers: list[tuple[bytes, bytes]], response: dict[str, Any]
) -> dict[str, object]:
    client = scope.get("client")
    return {
        "method": scope.get("method"),
        "path": scope.get("path"),
        "route": _route_template(scope),
        "query": _redacted_query(scope.get("query_string", b"")) or None,
        "client": client[0] if client else None,
        "user_agent": _header(headers, b"user-agent") or None,
        "request_bytes": int(_header(headers, b"content-length") or 0),
        "content_type": response["content_type"] or None,
        "streaming": "text/event-stream" in response["content_type"],
    }


def _finish_request(
    scope: Scope,
    headers: list[tuple[bytes, bytes]],
    response: dict[str, Any],
    started_at: float,
    error: BaseException | None,
    error_trace: str | None,
    disconnected: bool,
) -> None:
    status: int = response["status"] or (500 if error else 0)
    content_type: str = response["content_type"]
    if (
        error is None
        and scope.get("method") == "GET"
        and status < 400
        and content_type.startswith(STATIC_CONTENT_TYPES)
    ):
        if response["event_id"] is not None:
            telemetry.finish(response["event_id"])
        return
    level = (
        "error"
        if (error is not None and not disconnected) or status >= 500
        else "warning"
        if status >= 400 or disconnected
        else "info"
    )
    data = _request_data(scope, headers, response)
    data.update(
        {
            "status_code": status,
            "response_bytes": response["bytes"],
            "ttfb_ms": None if response["ttfb"] is None else round(response["ttfb"] * 1000, 2),
        }
    )
    message: str | None = None
    if error is not None:
        message = "client déconnecté" if disconnected else f"{type(error).__name__}: {error}"
        data["error_type"] = type(error).__name__
        if not disconnected:
            data["traceback"] = error_trace
    elif status >= 400 and response["body"]:
        body_text = bytes(response["body"]).decode("utf-8", errors="replace")
        data["error_body"] = body_text
        message = _error_detail(body_text)
    path = str(scope.get("path"))
    route = _route_template(scope)
    name = f"{scope.get('method')} {route or path}"
    status_text = "disconnected" if disconnected else str(status)
    if response["event_id"] is not None:
        telemetry.finish(
            response["event_id"], level=level, status=status_text, message=message, data=data
        )
        return
    telemetry.record(
        "http_request",
        level=level,
        started_at=started_at,
        name=name,
        status=status_text,
        request_id=scope.get("state", {}).get("request_id"),
        session_id=_session_from_path(path),
        message=message,
        data=data,
    )


def _error_detail(body: str) -> str:
    match = re.search(r'"detail"\s*:\s*"((?:[^"\\]|\\.)*)"', body)
    return (match.group(1) if match else body)[:300]


class TelemetryLogHandler(logging.Handler):
    _local = threading.local()

    def emit(self, record: logging.LogRecord) -> None:
        if getattr(self._local, "busy", False):
            return
        message = record.getMessage()
        if message.startswith("Exception in ASGI application"):
            return
        self._local.busy = True
        try:
            telemetry.record(
                "log",
                level="error" if record.levelno >= logging.ERROR else "warning",
                started_at=record.created,
                ended_at=record.created,
                name=record.name,
                status=record.levelname.lower(),
                message=message[:2000],
                data={
                    "logger": record.name,
                    "module": record.module,
                    "function": record.funcName,
                    "line": record.lineno,
                    "file": record.pathname,
                    "traceback": "".join(traceback.format_exception(*record.exc_info))
                    if record.exc_info and record.exc_info[0] is not None
                    else None,
                },
            )
        finally:
            self._local.busy = False


def install_log_handler() -> None:
    for logger in (logging.getLogger(), logging.getLogger("uvicorn")):
        if not any(isinstance(handler, TelemetryLogHandler) for handler in logger.handlers):
            logger.addHandler(TelemetryLogHandler(level=logging.WARNING))


def on_startup(profile: str) -> None:
    started = time.time()
    telemetry.set_retention_days(load_telemetry_retention_days())
    telemetry.mark_interrupted(before=started)
    telemetry.prune()
    telemetry.record(
        "server",
        name="startup",
        status="started",
        message="démarrage du serveur",
        data={"profile": profile},
    )


def _split(value: str | None) -> tuple[str, ...]:
    return tuple(part for part in (value or "").split(",") if part)


@router.get("/telemetry/events", tags=["Telemetry"])
def list_events(
    since: float | None = None,
    until: float | None = None,
    kinds: str | None = None,
    levels: str | None = None,
    session_id: str | None = None,
    turn_id: str | None = None,
    request_id: str | None = None,
    q: str | None = None,
    before_id: int | None = None,
    limit: int = 200,
) -> dict[str, object]:
    events = telemetry.query_events(
        telemetry.EventFilter(
            since=since,
            until=until,
            kinds=_split(kinds),
            levels=_split(levels),
            session_id=session_id,
            turn_id=turn_id,
            request_id=request_id,
            query=q.strip() if q and q.strip() else None,
            before_id=before_id,
        ),
        limit=max(1, min(limit, 1000)),
    )
    titles = _titles({str(e["session_id"]) for e in events if e["session_id"]})
    for event in events:
        event["session_title"] = titles.get(str(event["session_id"]))
    return {
        "events": events,
        "next_before_id": events[-1]["id"] if len(events) == limit else None,
        "now": time.time(),
    }


@router.get("/telemetry/events/{event_id}", tags=["Telemetry"])
def get_event(event_id: int) -> dict[str, object]:
    event = telemetry.get_event(event_id)
    if event is None:
        raise HTTPException(404, "unknown event")
    if event["session_id"]:
        event["session_title"] = _titles({str(event["session_id"])}).get(str(event["session_id"]))
    related: list[dict[str, object]] = []
    if event["turn_id"]:
        related = telemetry.query_events(
            telemetry.EventFilter(turn_id=str(event["turn_id"])), limit=500
        )
    elif event["request_id"]:
        related = telemetry.query_events(
            telemetry.EventFilter(request_id=str(event["request_id"])), limit=500
        )
    event["related"] = [
        {
            key: r[key]
            for key in ("id", "kind", "level", "name", "status", "started_at", "duration_ms")
        }
        for r in related
        if r["id"] != event_id
    ]
    return event


def _titles(session_ids: set[str]) -> dict[str, str]:
    titles: dict[str, str] = {}
    for session_id in session_ids:
        try:
            title = load_title(session_id)
        except ValueError:
            title = None
        if title:
            titles[session_id] = title
    return titles


def _percentile(values: list[float], pct: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    index = min(len(ordered) - 1, max(0, round(pct / 100 * (len(ordered) - 1))))
    return round(ordered[index], 2)


def _latency(values: list[float]) -> dict[str, float | None]:
    return {
        "p50": _percentile(values, 50),
        "p95": _percentile(values, 95),
        "max": round(max(values), 2) if values else None,
        "count": len(values),
    }


def _number(data: dict[str, Any], key: str) -> float:
    value = data.get(key)
    return float(value) if isinstance(value, int | float) and not isinstance(value, bool) else 0.0


@router.get("/telemetry/stats", tags=["Telemetry"])
def get_stats(period: str = "24h") -> dict[str, object]:
    span = PERIODS.get(period, PERIODS["24h"])
    now = time.time()
    since = now - span
    bucket_seconds = span / BUCKETS
    series = [
        {
            "t": since + i * bucket_seconds,
            "http": 0,
            "model": 0,
            "tool": 0,
            "turn": 0,
            "errors": 0,
            "warnings": 0,
        }
        for i in range(BUCKETS)
    ]
    totals: dict[str, float] = defaultdict(float)
    latencies: dict[str, list[float]] = defaultdict(list)
    models: dict[str, dict[str, Any]] = {}
    tools: dict[str, dict[str, Any]] = {}
    routes: dict[str, dict[str, Any]] = {}
    for row in telemetry.rows_since(since):
        kind = row["kind"]
        level = row["level"]
        duration = row["duration_ms"]
        data: dict[str, Any] = json.loads(row["data"])
        totals["events"] += 1
        if row["ended_at"] is None:
            totals["in_progress"] += 1
        if level == "error":
            totals["errors"] += 1
        elif level == "warning":
            totals["warnings"] += 1
        index = int((row["started_at"] - since) // bucket_seconds)
        if 0 <= index < BUCKETS:
            bucket = series[index]
            key = {
                "http_request": "http",
                "model_call": "model",
                "tool_call": "tool",
                "turn": "turn",
            }.get(kind)
            if key:
                bucket[key] += 1
            if level == "error":
                bucket["errors"] += 1
            elif level == "warning":
                bucket["warnings"] += 1
        if kind == "http_request":
            totals["http_requests"] += 1
            if level != "info":
                totals["http_errors"] += 1
            route = row["name"] or "?"
            entry = routes.setdefault(
                route, {"route": route, "count": 0, "errors": 0, "durations": []}
            )
            entry["count"] += 1
            entry["errors"] += level != "info"
            if duration is not None and not data.get("streaming"):
                latencies["http"].append(duration)
                entry["durations"].append(duration)
        elif kind == "model_call":
            totals["model_calls"] += 1
            totals["prompt_tokens"] += _number(data, "prompt_tokens")
            totals["completion_tokens"] += _number(data, "completion_tokens")
            totals["reasoning_tokens"] += _number(data, "reasoning_tokens")
            cost = data.get("provider_cost_usd")
            if not isinstance(cost, int | float):
                cost = data.get("cost_usd")
            totals["cost_usd"] += float(cost) if isinstance(cost, int | float) else 0.0
            name = row["name"] or "?"
            entry = models.setdefault(
                name,
                {
                    "model": name,
                    "calls": 0,
                    "errors": 0,
                    "length_cuts": 0,
                    "tokens": 0,
                    "cost_usd": 0.0,
                    "durations": [],
                    "ttft": [],
                },
            )
            entry["calls"] += 1
            entry["errors"] += level == "error"
            entry["length_cuts"] += row["status"] == "length"
            entry["tokens"] += _number(data, "total_tokens")
            entry["cost_usd"] += float(cost) if isinstance(cost, int | float) else 0.0
            if duration is not None and row["status"] not in ("streaming", "interrupted"):
                latencies["model"].append(duration)
                entry["durations"].append(duration)
            ttft = data.get("first_token_seconds")
            if isinstance(ttft, int | float):
                latencies["first_token"].append(ttft * 1000)
                entry["ttft"].append(ttft * 1000)
        elif kind == "tool_call":
            totals["tool_calls"] += 1
            name = row["name"] or "?"
            entry = tools.setdefault(name, {"tool": name, "calls": 0, "errors": 0, "durations": []})
            entry["calls"] += 1
            if row["status"] == "error":
                totals["tool_errors"] += 1
                entry["errors"] += 1
            if duration is not None:
                latencies["tool"].append(duration)
                entry["durations"].append(duration)
        elif kind == "turn":
            totals["turns"] += 1
            if row["status"] not in ("done", "running"):
                totals["turns_failed"] += 1
            if duration is not None:
                latencies["turn"].append(duration)
        elif kind == "compression":
            totals["compressions"] += 1

    def finalize(entry: dict[str, Any]) -> dict[str, Any]:
        durations = entry.pop("durations")
        ttft = entry.pop("ttft", None)
        entry["latency"] = _latency(durations)
        if ttft is not None:
            entry["first_token"] = _latency(ttft)
        if "cost_usd" in entry:
            entry["cost_usd"] = round(entry["cost_usd"], 6)
        return entry

    recent_errors = telemetry.query_events(
        telemetry.EventFilter(since=since, levels=("error",)), limit=8
    )
    return {
        "period": {"since": since, "until": now, "bucket_seconds": bucket_seconds, "key": period},
        "totals": {key: round(value, 6) for key, value in totals.items()},
        "latency": {key: _latency(values) for key, values in latencies.items()},
        "series": series,
        "models": sorted((finalize(e) for e in models.values()), key=lambda e: -e["calls"]),
        "tools": sorted((finalize(e) for e in tools.values()), key=lambda e: -e["calls"])[:15],
        "routes": sorted((finalize(e) for e in routes.values()), key=lambda e: -e["count"])[:15],
        "recent_errors": recent_errors,
        "storage": telemetry.storage_info(),
    }


@router.get("/telemetry/sessions", tags=["Telemetry"])
def list_sessions(period: str = "7d") -> list[dict[str, Any]]:
    since = time.time() - PERIODS.get(period, PERIODS["7d"])
    sessions: dict[str, dict[str, Any]] = {}
    for row in telemetry.session_rows(since):
        session_id = row["session_id"]
        entry = sessions.setdefault(
            session_id,
            {
                "session_id": session_id,
                "project_id": row["project_id"],
                "first_at": row["started_at"],
                "last_at": row["started_at"],
                "turns": 0,
                "running": 0,
                "model_calls": 0,
                "tool_calls": 0,
                "errors": 0,
                "warnings": 0,
                "tokens": 0,
                "cost_usd": 0.0,
                "busy_ms": 0.0,
                "models": [],
            },
        )
        entry["project_id"] = entry["project_id"] or row["project_id"]
        entry["last_at"] = max(entry["last_at"], row["ended_at"] or row["started_at"])
        if row["level"] == "error":
            entry["errors"] += 1
        elif row["level"] == "warning":
            entry["warnings"] += 1
        kind = row["kind"]
        data: dict[str, Any] = json.loads(row["data"])
        if kind == "turn":
            entry["turns"] += 1
            if row["ended_at"] is None:
                entry["running"] += 1
            entry["busy_ms"] += row["duration_ms"] or 0.0
        elif kind == "model_call":
            entry["model_calls"] += 1
            entry["tokens"] += _number(data, "total_tokens")
            cost = data.get("provider_cost_usd")
            if not isinstance(cost, int | float):
                cost = data.get("cost_usd")
            entry["cost_usd"] += float(cost) if isinstance(cost, int | float) else 0.0
            model = data.get("model")
            if isinstance(model, str) and model not in entry["models"]:
                entry["models"].append(model)
        elif kind == "tool_call":
            entry["tool_calls"] += 1
    titles = _titles(set(sessions))
    projects = {project.id: project.name for project in load_projects()}
    result: list[dict[str, Any]] = []
    for entry in sessions.values():
        if not (entry["turns"] or entry["model_calls"] or entry["tool_calls"] or entry["errors"]):
            continue
        entry["title"] = titles.get(entry["session_id"])
        entry["project_name"] = projects.get(entry["project_id"]) if entry["project_id"] else None
        entry["cost_usd"] = round(entry["cost_usd"], 6)
        result.append(entry)
    return sorted(result, key=lambda e: -e["last_at"])


@router.get("/telemetry/sessions/{session_id}/trace", tags=["Telemetry"])
def session_trace(session_id: str, since: float | None = None) -> dict[str, object]:
    events = telemetry.session_events(session_id, since=since)
    request_ids = sorted(
        {str(e["request_id"]) for e in events if e["kind"] == "turn" and e["request_id"]}
    )
    known = {e["id"] for e in events}
    events.extend(e for e in telemetry.turn_requests(request_ids) if e["id"] not in known)
    events.sort(key=lambda e: (e["started_at"], e["id"]))
    return {
        "session_id": session_id,
        "title": _titles({session_id}).get(session_id),
        "events": events,
        "now": time.time(),
    }


class TelemetrySettings(BaseModel):
    capture_payloads: bool
    retention_days: int = Field(ge=1, le=365)


@router.get("/telemetry/settings", tags=["Telemetry"])
def get_settings() -> dict[str, object]:
    return {
        "capture_payloads": load_telemetry_capture_payloads(),
        "retention_days": load_telemetry_retention_days(),
        "storage": telemetry.storage_info(),
    }


@router.put("/telemetry/settings", tags=["Telemetry"])
def put_settings(body: TelemetrySettings) -> dict[str, object]:
    save_telemetry_capture_payloads(body.capture_payloads)
    save_telemetry_retention_days(body.retention_days)
    telemetry.set_retention_days(body.retention_days)
    telemetry.prune()
    return get_settings()


@router.delete("/telemetry/events", tags=["Telemetry"])
def clear_events() -> dict[str, bool]:
    telemetry.clear()
    return {"ok": True}


class ClientError(BaseModel):
    message: str = Field(max_length=4000)
    source: str = Field(default="window", max_length=100)
    stack: str | None = Field(default=None, max_length=20000)
    url: str | None = Field(default=None, max_length=2000)
    session_id: str | None = Field(default=None, max_length=200)
    context: dict[str, object] | None = None


@router.post("/telemetry/client", tags=["Telemetry"])
def report_client_error(body: ClientError) -> dict[str, bool]:
    telemetry.record(
        "client_error",
        level="error",
        name=body.source,
        status="error",
        session_id=body.session_id,
        message=body.message[:500],
        data={"stack": body.stack, "url": body.url, "context": body.context},
    )
    return {"ok": True}
