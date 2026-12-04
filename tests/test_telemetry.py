import json
import logging
import time
from typing import Any

import pytest
from fastapi.testclient import TestClient
from openai.types.chat import ChatCompletionMessageFunctionToolCall
from openai.types.chat.chat_completion_message_function_tool_call import Function

import server
from triton.api import chat as chat_api
from triton.api import telemetry as telemetry_api
from triton.llm import agent_loop, chat_loop
from triton.llm.api import ChatResult
from triton.storage import projects, sessions, settings, telemetry


@pytest.fixture(autouse=True)
def _isolated_storage(tmp_path, monkeypatch):
    monkeypatch.setattr(sessions, "SESSIONS_DIR", tmp_path / "sessions")
    monkeypatch.setattr(settings, "SETTINGS_FILE", tmp_path / "settings.json")
    monkeypatch.setattr(projects, "PROJECTS_FILE", tmp_path / "projects.json")
    monkeypatch.setattr(chat_api, "is_api_key_configured", lambda: True)


@pytest.fixture
def client():
    return TestClient(server.app)


def _result(
    content: str | None = None,
    tool: str | None = None,
    finish_reason: str = "stop",
    reasoning: str | None = None,
) -> ChatResult:
    tool_calls = []
    if tool:
        tool_calls.append(
            ChatCompletionMessageFunctionToolCall(
                id="call_1", type="function", function=Function(name=tool, arguments="{}")
            )
        )
    return ChatResult(
        content=content,
        tool_calls=tool_calls,
        model="test/model",
        prompt_tokens=100,
        completion_tokens=20,
        total_tokens=120,
        finish_reason=finish_reason,
        reasoning=reasoning,
        reasoning_tokens=15 if reasoning else 0,
        first_chunk_seconds=0.25,
    )


def _stub_model(monkeypatch, replies):
    calls: list[dict[str, object]] = []

    def fake_stream_chat(messages, tools=None, model=None, reasoning_effort=None):
        calls.append({"reasoning_effort": reasoning_effort})
        reply = replies[min(len(calls) - 1, len(replies) - 1)]
        if isinstance(reply, Exception):
            raise reply
        if reply.content:
            yield reply.content
        yield reply

    monkeypatch.setattr(chat_loop, "stream_chat", fake_stream_chat)
    return calls


def _session_path(tmp_path, name="trace-test"):
    path = tmp_path / "sessions" / f"{name}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def _events(**filters: Any) -> list[dict[str, Any]]:
    return list(reversed(telemetry.query_events(telemetry.EventFilter(**filters), limit=500)))


def test_record_finish_and_query_round_trip():
    event_id = telemetry.record(
        "model_call", in_progress=True, name="m", session_id="s1", data={"a": 1}
    )
    running = telemetry.get_event(event_id or 0)
    assert running is not None
    assert running["ended_at"] is None
    assert running["duration_ms"] is None

    telemetry.finish(event_id, status="stop", data={"b": 2}, response_payload={"content": "hi"})
    done = telemetry.get_event(event_id or 0)
    assert done is not None
    assert done["status"] == "stop"
    assert done["data"] == {"a": 1, "b": 2}
    assert done["payload"] == {"request": None, "response": {"content": "hi"}}
    assert isinstance(done["duration_ms"], float)

    telemetry.record("tool_call", level="warning", name="read_file", session_id="s2")
    assert [e["kind"] for e in _events(session_id="s1")] == ["model_call"]
    assert [e["kind"] for e in _events(levels=("warning",))] == ["tool_call"]
    assert [e["kind"] for e in _events(query="read_file")] == ["tool_call"]


def test_prune_drops_events_older_than_the_retention():
    telemetry.record("server", started_at=time.time() - 40 * 86400)
    telemetry.record("server")
    telemetry.set_retention_days(30)
    telemetry.prune()
    assert len(_events()) == 1


def test_events_still_running_at_startup_are_marked_interrupted():
    event_id = telemetry.record("turn", in_progress=True, started_at=time.time() - 5)
    telemetry.mark_interrupted(before=time.time())
    event = telemetry.get_event(event_id or 0)
    assert event is not None
    assert event["status"] == "interrupted"
    assert event["level"] == "warning"
    assert event["ended_at"] is not None


def test_a_turn_links_its_model_and_tool_calls(tmp_path, monkeypatch):
    _stub_model(
        monkeypatch,
        [_result(tool="no_such_tool", reasoning="thinking"), _result(content="fini")],
    )

    events = list(
        chat_api.run_chat_stream(
            _session_path(tmp_path), [{"role": "user", "content": "anime la tourelle"}]
        )
    )
    assert any("event: done" in e for e in events)

    turns = _events(kinds=("turn",))
    assert len(turns) == 1
    turn = turns[0]
    assert turn["status"] == "done"
    assert turn["message"] == "anime la tourelle"
    assert turn["session_id"] == "trace-test"
    data = turn["data"]
    assert isinstance(data, dict)
    assert data["model_calls"] == 2
    assert data["tool_calls"] == 1
    assert data["tool_errors"] == 1
    assert data["total_tokens"] == 240

    children = _events(turn_id=turn["turn_id"])
    kinds = [e["kind"] for e in children]
    assert kinds.count("model_call") == 2
    assert kinds.count("tool_call") == 1

    model_calls = [e for e in children if e["kind"] == "model_call"]
    assert all(e["ended_at"] is not None for e in model_calls)
    first = telemetry.get_event(int(str(model_calls[0]["id"])))
    assert first is not None
    first_data = first["data"]
    assert isinstance(first_data, dict)
    assert first_data["iteration"] == 1
    assert first_data["first_token_seconds"] == 0.25
    assert first_data["reasoning_tokens"] == 15
    payload = first["payload"]
    assert isinstance(payload, dict)
    assert payload["request"] is None
    assert payload["response"]["reasoning"] == "thinking"

    tool = next(e for e in children if e["kind"] == "tool_call")
    assert tool["name"] == "no_such_tool"
    assert tool["status"] == "error"
    assert tool["level"] == "warning"


def test_full_payload_capture_is_opt_in(tmp_path, monkeypatch):
    settings.save_telemetry_capture_payloads(True)
    _stub_model(monkeypatch, [_result(content="ok")])

    list(chat_api.run_chat_stream(_session_path(tmp_path), [{"role": "user", "content": "salut"}]))

    model_call = _events(kinds=("model_call",))[0]
    event = telemetry.get_event(int(str(model_call["id"])))
    assert event is not None
    payload = event["payload"]
    assert isinstance(payload, dict)
    assert payload["request"]["messages"][-1]["content"] == "salut"


def test_a_length_cut_is_a_warning_on_the_call_and_the_turn(tmp_path, monkeypatch):
    _stub_model(monkeypatch, [_result(finish_reason="length"), _result(content="ok")])

    list(chat_api.run_chat_stream(_session_path(tmp_path), [{"role": "user", "content": "go"}]))

    model_calls = _events(kinds=("model_call",))
    assert [e["status"] for e in model_calls] == ["length", "stop"]
    assert model_calls[0]["level"] == "warning"
    infos = _events(kinds=("info",))
    assert infos[0]["level"] == "warning"
    assert "cut off" in str(infos[0]["message"])


def test_a_crash_inside_the_loop_is_recorded_and_reported(tmp_path, monkeypatch):
    _stub_model(monkeypatch, [_result(content="ok")])

    def broken_compress(_messages):
        raise RuntimeError("boom")

    original = agent_loop._agent_loop

    def crashing_loop(*args, **kwargs):
        kwargs["compress"] = broken_compress
        return original(*args, **kwargs)

    monkeypatch.setattr(agent_loop, "_agent_loop", crashing_loop)

    events = list(
        chat_api.run_chat_stream(_session_path(tmp_path), [{"role": "user", "content": "go"}])
    )

    assert any("event: error" in e and "boom" in e for e in events)
    turn = _events(kinds=("turn",))[0]
    assert turn["status"] == "exception"
    assert turn["level"] == "error"
    exception = _events(kinds=("exception",))[0]
    data = exception["data"]
    assert isinstance(data, dict)
    assert "RuntimeError: boom" in str(data["traceback"])


def test_a_failed_model_call_is_closed_as_an_error(tmp_path, monkeypatch):
    _stub_model(monkeypatch, [ValueError("bad request")])

    with pytest.raises(ValueError):
        list(chat_loop.timed_stream_chat([{"role": "user", "content": "x"}], session_id="s"))

    call = _events(kinds=("model_call",))[0]
    assert call["status"] == "error"
    assert call["level"] == "error"
    assert "bad request" in str(call["message"])


def test_http_requests_are_recorded_with_route_status_and_request_id(client):
    response = client.get("/sessions/does-not-exist/cost")
    assert "x-request-id" in response.headers

    requests = _events(kinds=("http_request",))
    assert len(requests) == 1
    request = requests[0]
    assert request["request_id"] == response.headers["x-request-id"]
    assert request["name"] == "GET /sessions/{session_id}/cost"
    assert request["session_id"] == "does-not-exist"
    assert request["status"] == str(response.status_code)


def test_http_errors_keep_the_error_detail(client):
    response = client.put(
        "/telemetry/settings", json={"capture_payloads": True, "retention_days": 0}
    )
    assert response.status_code == 422
    assert _events(kinds=("http_request",)) == []

    client.post("/chat/confirm", json={"confirmation_id": "nope", "approved": True})
    request = _events(kinds=("http_request",))[0]
    assert request["status"] == "404"
    assert request["level"] == "warning"
    assert request["message"] == "unknown or already-processed confirmation"


def test_a_chat_request_and_its_turn_share_the_request_id(client, monkeypatch):
    _stub_model(monkeypatch, [_result(content="ok")])

    response = client.post("/chat", json={"message": "bonjour"})
    assert response.status_code == 200

    turn = _events(kinds=("turn",))[0]
    request = _events(kinds=("http_request",))[0]
    assert turn["request_id"] == request["request_id"] == response.headers["x-request-id"]
    request_data = request["data"]
    assert isinstance(request_data, dict)
    assert request_data["streaming"] is True

    trace = client.get(f"/telemetry/sessions/{turn['session_id']}/trace").json()
    assert {e["kind"] for e in trace["events"]} >= {"turn", "model_call", "http_request"}


def test_stats_sessions_and_settings_endpoints(client, tmp_path, monkeypatch):
    _stub_model(monkeypatch, [_result(tool="no_such_tool"), _result(content="ok")])
    list(chat_api.run_chat_stream(_session_path(tmp_path), [{"role": "user", "content": "go"}]))

    stats = client.get("/telemetry/stats?period=1h").json()
    assert stats["totals"]["turns"] == 1
    assert stats["totals"]["model_calls"] == 2
    assert stats["totals"]["tool_errors"] == 1
    assert stats["models"][0]["model"] == "test/model"
    assert stats["models"][0]["first_token"]["p50"] == 250
    assert len(stats["series"]) == telemetry_api.BUCKETS

    listed = client.get("/telemetry/sessions?period=24h").json()
    assert listed[0]["session_id"] == "trace-test"
    assert listed[0]["turns"] == 1

    events = client.get("/telemetry/events?kinds=tool_call").json()["events"]
    detail = client.get(f"/telemetry/events/{events[0]['id']}").json()
    assert detail["payload"]["response"]["result"].startswith("unknown tool")
    assert {r["kind"] for r in detail["related"]} >= {"turn", "model_call"}

    saved = client.put(
        "/telemetry/settings", json={"capture_payloads": True, "retention_days": 7}
    ).json()
    assert saved["capture_payloads"] is True
    assert saved["retention_days"] == 7

    assert client.delete("/telemetry/events").json() == {"ok": True}
    assert client.get("/telemetry/events").json()["events"] == []


def test_client_errors_and_server_warnings_are_recorded(client):
    client.post(
        "/telemetry/client",
        json={"message": "TypeError: x is undefined", "source": "window", "stack": "at foo"},
    )
    telemetry_api.install_log_handler()
    logging.getLogger("triton.test").warning("disk almost full")

    client_error = _events(kinds=("client_error",))[0]
    assert client_error["message"] == "TypeError: x is undefined"
    log = _events(kinds=("log",))[0]
    assert log["message"] == "disk almost full"
    assert log["level"] == "warning"
    data = log["data"]
    assert isinstance(data, dict)
    assert data["logger"] == "triton.test"


def test_existing_log_events_reach_the_journal_too():
    from triton.storage.logs import LOGS_FILE, log_event

    log_event(type="image_generation_error", model="img/model", message="quota")
    event = _events(kinds=("image_generation_error",))[0]
    assert event["level"] == "error"
    assert event["name"] == "img/model"
    assert json.loads(LOGS_FILE.read_text().splitlines()[0])["type"] == "image_generation_error"
