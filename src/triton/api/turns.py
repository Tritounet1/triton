import json
import threading
import time
import traceback
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass, field

import anyio

from triton.api import state
from triton.storage import telemetry

FINISHED_TURN_TTL_SECONDS = 15 * 60
HEARTBEAT_SECONDS = 15.0
POLL_SECONDS = 0.05


def _sse(event: str, data: dict[str, object]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


class TurnBusyError(Exception):
    pass


@dataclass
class Turn:
    session_id: str
    user_message: str
    request_id: str | None = None
    started_at: float = field(default_factory=time.time)
    finished_at: float | None = None
    cancel_requested: bool = False
    chunks: list[str] = field(default_factory=list)
    lock: threading.Lock = field(default_factory=threading.Lock)

    @property
    def done(self) -> bool:
        return self.finished_at is not None

    def append(self, chunk: str) -> None:
        with self.lock:
            self.chunks.append(chunk)

    def finish(self) -> None:
        with self.lock:
            self.chunks.append(_sse("end", {"session_id": self.session_id}))
            self.finished_at = time.time()

    def read(self, after: int) -> tuple[list[tuple[int, str]], bool]:
        with self.lock:
            start = max(after, 0)
            return [
                (index + 1, chunk) for index, chunk in enumerate(self.chunks[start:], start)
            ], self.done

    def summary(self) -> dict[str, object]:
        with self.lock:
            return {
                "session_id": self.session_id,
                "user_message": self.user_message,
                "started_at": self.started_at,
                "finished_at": self.finished_at,
                "running": self.finished_at is None,
                "events": len(self.chunks),
            }


_turns: dict[str, Turn] = {}
_registry_lock = threading.Lock()


def _evict_finished(now: float) -> None:
    for session_id, turn in list(_turns.items()):
        if turn.finished_at is not None and now - turn.finished_at > FINISHED_TURN_TTL_SECONDS:
            del _turns[session_id]


def _drive(turn: Turn, stream: Iterator[str]) -> None:
    try:
        for chunk in stream:
            turn.append(chunk)
            if turn.cancel_requested:
                close = getattr(stream, "close", None)
                if callable(close):
                    close()
                break
    except Exception as exc:
        telemetry.record(
            "exception",
            level="error",
            name=type(exc).__name__,
            status="exception",
            session_id=turn.session_id,
            request_id=turn.request_id,
            message=f"{type(exc).__name__}: {exc}",
            data={"where": "background_turn", "traceback": traceback.format_exc()},
        )
        turn.append(
            _sse(
                "error",
                {
                    "message": f"erreur interne de Triton ({type(exc).__name__}) : {exc}",
                    "session_id": turn.session_id,
                },
            )
        )
    finally:
        state.CANCELLED_SESSIONS.discard(turn.session_id)
        turn.finish()


def start_turn(
    session_id: str, user_message: str, stream: Iterator[str], request_id: str | None = None
) -> Turn:
    with _registry_lock:
        _evict_finished(time.time())
        current = _turns.get(session_id)
        if current is not None and not current.done:
            raise TurnBusyError(session_id)
        turn = Turn(session_id=session_id, user_message=user_message, request_id=request_id)
        _turns[session_id] = turn
    threading.Thread(
        target=_drive, args=(turn, stream), name=f"turn-{session_id}", daemon=True
    ).start()
    return turn


def get_turn(session_id: str) -> Turn | None:
    with _registry_lock:
        _evict_finished(time.time())
        return _turns.get(session_id)


def running_turns() -> list[Turn]:
    with _registry_lock:
        _evict_finished(time.time())
        return [turn for turn in _turns.values() if not turn.done]


def cancel(session_id: str) -> bool:
    turn = get_turn(session_id)
    if turn is None or turn.done:
        return False
    turn.cancel_requested = True
    return True


def is_running(session_id: str) -> bool:
    turn = get_turn(session_id)
    return turn is not None and not turn.done


async def follow(turn: Turn, after: int = 0) -> AsyncIterator[str]:
    seq = max(after, 0)
    last_sent = time.monotonic()
    while True:
        chunks, done = turn.read(seq)
        for index, chunk in chunks:
            yield f"id: {index}\n{chunk}"
            seq = index
            last_sent = time.monotonic()
        if done and not chunks:
            return
        if time.monotonic() - last_sent >= HEARTBEAT_SECONDS:
            yield _sse("ping", {})
            last_sent = time.monotonic()
        await anyio.sleep(POLL_SECONDS)


def reset() -> None:
    with _registry_lock:
        _turns.clear()
