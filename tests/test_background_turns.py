import threading
import time

import pytest
from fastapi.testclient import TestClient

import server
from triton.api import chat as chat_api
from triton.api import turns
from triton.storage import sessions


@pytest.fixture(autouse=True)
def _isolated_sessions_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(sessions, "SESSIONS_DIR", tmp_path / "sessions")


@pytest.fixture(autouse=True)
def _fast_heartbeat(monkeypatch):
    monkeypatch.setattr(turns, "POLL_SECONDS", 0.01)


def _events(text: str) -> list[tuple[str | None, str]]:
    out: list[tuple[str | None, str]] = []
    for block in text.strip().split("\n\n"):
        seq = None
        event = ""
        for line in block.split("\n"):
            if line.startswith("id: "):
                seq = line[4:]
            elif line.startswith("event: "):
                event = line[7:]
        out.append((seq, event))
    return out


def _wait(predicate, timeout=5.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError("condition not met in time")


def test_a_turn_keeps_running_after_its_follower_goes_away():
    import anyio

    release = threading.Event()
    finished = threading.Event()

    def stream():
        yield "event: session\ndata: {}\n\n"
        release.wait(5)
        yield "event: done\ndata: {}\n\n"
        finished.set()

    turn = turns.start_turn("s1", "salut", stream())

    async def read_first() -> str:
        async for chunk in turns.follow(turn):
            return chunk
        return ""

    assert anyio.run(read_first).startswith("id: 1\nevent: session")
    assert turns.is_running("s1")
    release.set()
    _wait(finished.is_set)
    _wait(lambda: turn.done)
    assert [c.split("\n")[0] for _, c in turn.read(0)[0]] == [
        "event: session",
        "event: done",
        "event: end",
    ]


def test_a_client_resumes_after_the_last_event_it_received(monkeypatch):
    def fake_run_chat_stream(session_path, messages, **_kwargs):
        yield "event: session\ndata: {}\n\n"
        yield 'event: token\ndata: {"text": "a"}\n\n'
        yield "event: done\ndata: {}\n\n"

    monkeypatch.setattr(chat_api, "run_chat_stream", fake_run_chat_stream)
    client = TestClient(server.app)

    full = client.post("/chat", json={"message": "salut"})
    assert _events(full.text) == [("1", "session"), ("2", "token"), ("3", "done"), ("4", "end")]

    session_id = full.text.split('"session_id": "')[1].split('"')[0]
    summary = client.get(f"/chat/turns/{session_id}").json()
    assert summary["running"] is False
    assert summary["user_message"] == "salut"

    resumed = client.get(f"/chat/turns/{session_id}/stream", params={"after": 2})
    assert _events(resumed.text) == [("3", "done"), ("4", "end")]
    assert client.get("/chat/turns").json() == []


def test_a_second_message_is_refused_while_a_reply_is_running():
    release = threading.Event()

    def stream():
        yield "event: session\ndata: {}\n\n"
        release.wait(5)

    client = TestClient(server.app)
    path = sessions.new_session_path()
    sessions.save_session(path, [{"role": "system", "content": "s"}])
    turns.start_turn(path.stem, "1", stream())
    try:
        assert [t["session_id"] for t in client.get("/chat/turns").json()] == [path.stem]
        busy = client.post("/chat", json={"session_id": path.stem, "message": "2"})
        assert busy.status_code == 409
    finally:
        release.set()


def test_unknown_turns_have_no_summary_and_no_stream():
    client = TestClient(server.app)
    assert client.get("/chat/turns/nope").json() is None
    assert client.get("/chat/turns/nope/stream").status_code == 404


def test_a_crash_in_the_stream_still_ends_the_turn(monkeypatch):
    def broken(session_path, messages, **_kwargs):
        yield "event: session\ndata: {}\n\n"
        raise RuntimeError("boom")

    turn = turns.start_turn("s1", "hi", broken("p", []))
    _wait(lambda: turn.done)
    chunks, done = turn.read(0)
    assert done
    assert [c.split("\n")[0] for _, c in chunks] == ["event: session", "event: error", "event: end"]


def test_heartbeats_keep_an_idle_stream_alive(monkeypatch):
    import anyio

    monkeypatch.setattr(turns, "HEARTBEAT_SECONDS", 0.02)
    turn = turns.Turn(session_id="s", user_message="m")

    async def collect() -> list[str]:
        out: list[str] = []
        async for chunk in turns.follow(turn):
            out.append(chunk)
            if len(out) == 2:
                turn.finish()
        return out

    received = anyio.run(collect)
    assert received[0].startswith("event: ping") and received[1].startswith("event: ping")
    assert received[-1].startswith("id: 1\nevent: end")


def test_finished_turns_are_forgotten_after_a_while(monkeypatch):
    turn = turns.start_turn("old", "hi", iter(()))
    _wait(lambda: turn.done)
    assert turns.get_turn("old") is turn
    monkeypatch.setattr(turns, "FINISHED_TURN_TTL_SECONDS", 0)
    time.sleep(0.01)
    assert turns.get_turn("old") is None


def test_cancel_closes_the_running_stream_at_its_next_event():
    import triton.api.state as api_state

    step = threading.Event()
    closed = threading.Event()

    def stream():
        try:
            yield "event: session\ndata: {}\n\n"
            step.wait(5)
            yield "event: token\ndata: {}\n\n"
            yield "event: token\ndata: {}\n\n"
        finally:
            closed.set()

    turn = turns.start_turn("c1", "hi", stream())
    _wait(lambda: len(turn.read(0)[0]) == 1)
    client = TestClient(server.app)
    assert client.post("/chat/cancel", json={"session_id": "c1"}).json() == {"ok": True}
    step.set()
    _wait(lambda: turn.done)
    assert closed.is_set()
    assert [c.split("\n")[0] for _, c in turn.read(0)[0]] == [
        "event: session",
        "event: token",
        "event: end",
    ]
    assert "c1" not in api_state.CANCELLED_SESSIONS
