import datetime
import json
import time

from triton.paths import ROOT_DIR
from triton.storage import telemetry

LOGS_DIR = ROOT_DIR / "logs"
LOGS_FILE = LOGS_DIR / "events.jsonl"


def log_event(
    *,
    telemetry_id: int | None = None,
    record_telemetry: bool = True,
    request_payload: object = None,
    response_payload: object = None,
    **fields: object,
) -> int | None:
    """Appends a JSON line to the log file (timestamp + free-form fields)."""
    LOGS_FILE.parent.mkdir(parents=True, exist_ok=True)
    event = {
        "timestamp": datetime.datetime.now().isoformat(timespec="seconds"),
        **fields,
    }
    with LOGS_FILE.open("a", encoding="utf-8") as f:
        f.write(json.dumps(event, ensure_ascii=False) + "\n")
    if not record_telemetry:
        return None
    return _record_telemetry(fields, request_payload, response_payload, telemetry_id)


def _text(value: object) -> str | None:
    return value if isinstance(value, str) and value else None


def _record_telemetry(
    fields: dict[str, object],
    request_payload: object,
    response_payload: object,
    telemetry_id: int | None,
) -> int | None:
    kind = str(fields.get("type") or "event")
    ended_at = time.time()
    duration = fields.get("duration_seconds")
    started = fields.get("started_at")
    if isinstance(started, int | float):
        started_at = float(started)
    elif isinstance(duration, int | float):
        started_at = ended_at - float(duration)
    else:
        started_at = ended_at
    level = _text(fields.get("level")) or ("error" if "error" in kind else "info")
    name = _text(fields.get("tool")) or _text(fields.get("model")) or _text(fields.get("role"))
    data = {
        key: value
        for key, value in fields.items()
        if key not in ("type", "session_id", "turn_id", "request_id", "project_id", "level")
    }
    status = _text(fields.get("status")) or _text(fields.get("finish_reason"))
    if telemetry_id is not None:
        telemetry.finish(
            telemetry_id,
            level=level,
            name=name,
            status=status or "ok",
            message=_text(fields.get("message")),
            data=data,
            ended_at=ended_at,
            request_payload=request_payload,
            response_payload=response_payload,
        )
        return telemetry_id
    return telemetry.record(
        kind,
        level=level,
        started_at=started_at,
        ended_at=ended_at,
        name=name,
        status=status,
        session_id=_text(fields.get("session_id")),
        turn_id=_text(fields.get("turn_id")),
        request_id=_text(fields.get("request_id")),
        project_id=_text(fields.get("project_id")),
        message=_text(fields.get("message")),
        data=data,
        request_payload=request_payload,
        response_payload=response_payload,
    )


def events_for_month(month_key: str | None = None) -> list[dict[str, object]]:
    """Every logged event for one calendar month ('YYYY-MM', current month
    by default), regardless of `type` - the full, unfiltered scan
    current_month_cost() already did internally, now reusable directly by
    a caller that needs more than just the summed total (see api/logs.py's
    GET /logs/cost_summary)."""
    if not LOGS_FILE.exists():
        return []
    key = month_key or datetime.datetime.now().strftime("%Y-%m")
    events: list[dict[str, object]] = []
    for line in LOGS_FILE.read_text().splitlines():
        if not line.strip():
            continue
        event = json.loads(line)
        if str(event.get("timestamp", "")).startswith(key):
            events.append(event)
    return events


def current_month_cost() -> float:
    """Sums cost_usd across every logged event for the current calendar
    month, regardless of its `type` - a model_call, an orchestrator
    planning/synthesis call, a subagent call, whatever's logged with a
    cost_usd field counts, so a new cost-generating code path is covered
    automatically as long as it logs that field too. Backs the monthly
    budget check in api/chat.py (see storage/settings.py's
    load_monthly_budget/save_monthly_budget for the budget value itself)."""
    total = 0.0
    for event in events_for_month():
        cost = event.get("cost_usd")
        if isinstance(cost, int | float):
            total += cost
    return total
