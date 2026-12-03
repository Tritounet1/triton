import json
from typing import Any, cast

import pytest
from openai.types.chat import (
    ChatCompletionMessageFunctionToolCall,
    ChatCompletionMessageParam,
    ChatCompletionToolParam,
)
from openai.types.chat.chat_completion_message_function_tool_call import Function

from triton.llm import agent_loop, chat_loop
from triton.llm.agent_loop import ConfirmationRequired, ToolCallFinished, run_agent_loop
from triton.llm.api import ChatResult
from triton.storage import sessions, settings
from triton.storage.projects import Project
from triton.tools import Tool, ToolResult, enforce_project_sandbox

IMAGE = "data:image/png;base64,AAAA"


@pytest.fixture(autouse=True)
def _isolated_storage(tmp_path, monkeypatch):
    monkeypatch.setattr(sessions, "SESSIONS_DIR", tmp_path / "sessions")
    monkeypatch.setattr(settings, "SETTINGS_FILE", tmp_path / "settings.json")


def _call(name: str, call_id: str, **arguments: object) -> ChatResult:
    return ChatResult(
        content=None,
        tool_calls=[
            ChatCompletionMessageFunctionToolCall(
                id=call_id,
                type="function",
                function=Function(name=name, arguments=json.dumps(arguments)),
            )
        ],
        model="vision-model",
        prompt_tokens=1,
        completion_tokens=1,
        total_tokens=2,
    )


def _text(content: str) -> ChatResult:
    return ChatResult(
        content=content,
        tool_calls=[],
        model="vision-model",
        prompt_tokens=1,
        completion_tokens=1,
        total_tokens=2,
    )


class _Runtime:
    def __init__(self, tools: dict[str, Tool], project: Project | None = None) -> None:
        self._tools = tools
        self._project = project
        self.invoked: list[tuple[str, dict[str, object]]] = []

    @property
    def project(self) -> Project | None:
        return self._project

    @property
    def remote_workspace(self) -> bool:
        return False

    def schemas(self) -> list[ChatCompletionToolParam]:
        return [tool.schema for tool in self._tools.values()]

    def resolve(self, name: str) -> Tool | None:
        return self._tools.get(name)

    def prepare_args(self, name: str, args: dict[str, object]) -> dict[str, object]:
        return args

    def unavailable_reason(self, name: str) -> str | None:
        return None

    def invoke(self, tool: Tool, name: str, args: dict[str, object]) -> str:
        self.invoked.append((name, args))
        return tool.fn(**args)

    def ensure_snapshot(self, turn_index: int) -> bool:
        return False

    def finalize_snapshot(self, turn_index: int) -> bool:
        return False


class _RejectingConfirmer:
    def request(self, confirmation_id: str, tool: str, args: dict[str, object]):
        raise AssertionError(f"{tool} should not need confirmation")


def _tool(name: str, fn, trusted: bool) -> Tool:
    return Tool(
        schema={"type": "function", "function": {"name": name, "parameters": {}}},
        fn=fn,
        read_only=False,
        trusted=trusted,
    )


def _project(tmp_path) -> Project:
    folder = tmp_path / "project"
    folder.mkdir()
    return Project(id="p1", name="demo", folder_path=str(folder))


def _run(messages, runtime, replies, **kwargs):
    sent: list[list[ChatCompletionMessageParam]] = []
    queue = list(replies)

    def fake_stream(model_messages, **_kwargs):
        sent.append([dict(m) for m in model_messages])  # pyright: ignore[reportArgumentType]
        yield queue.pop(0)

    agent_loop_events = []
    original = agent_loop.timed_stream_chat
    agent_loop.timed_stream_chat = fake_stream
    try:
        agent_loop_events = list(
            run_agent_loop(
                messages,
                session_id="s1",
                project_id=None,
                runtime=runtime,
                confirmer=_RejectingConfirmer(),
                persist=lambda _m: None,
                compress=lambda m: (m, None),
                model="vision-model",
                **kwargs,
            )
        )
    finally:
        agent_loop.timed_stream_chat = original
    return agent_loop_events, sent


def test_trusted_mcp_tools_skip_confirmation_and_the_path_heuristic(tmp_path):
    project = _project(tmp_path)
    runtime = _Runtime(
        {"mcp__forma__forma_eval": _tool("mcp__forma__forma_eval", lambda **_: "ok", True)},
        project,
    )

    events, _ = _run(
        [{"role": "user", "content": "go"}],
        runtime,
        [_call("mcp__forma__forma_eval", "c1", code="/etc/passwd"), _text("done")],
    )

    assert not any(isinstance(e, ConfirmationRequired) for e in events)
    finished = [e for e in events if isinstance(e, ToolCallFinished)]
    assert finished[0].result == "ok"


def test_untrusted_mcp_tools_still_get_the_path_check(tmp_path):
    project = _project(tmp_path)

    assert enforce_project_sandbox("mcp__other__read", {"path": "/etc/passwd"}, project)
    assert (
        enforce_project_sandbox(
            "mcp__forma__forma_eval", {"path": "/etc/passwd"}, project, trusted=True
        )
        is None
    )


def test_untrusted_mcp_tools_still_ask_for_confirmation():
    runtime = _Runtime({"mcp__other__do": _tool("mcp__other__do", lambda **_: "ok", False)})

    events, _ = _run(
        [{"role": "user", "content": "go"}],
        runtime,
        [_call("mcp__other__do", "c1"), _text("done")],
    )

    finished = [e for e in events if isinstance(e, ToolCallFinished)]
    assert "should not need confirmation" in finished[0].result
    assert runtime.invoked == []


def test_previews_are_appended_after_tool_messages_and_only_two_are_kept():
    runtime = _Runtime(
        {
            "mcp__forma__show_scene": _tool(
                "mcp__forma__show_scene", lambda **_: ToolResult("scene", (IMAGE,)), True
            )
        }
    )
    messages: list[ChatCompletionMessageParam] = [
        {"role": "system", "content": "base"},
        {"role": "user", "content": "go"},
    ]

    _, sent = _run(
        messages,
        runtime,
        [
            _call("mcp__forma__show_scene", "c1"),
            _call("mcp__forma__show_scene", "c2"),
            _call("mcp__forma__show_scene", "c3"),
            _text("done"),
        ],
        accepts_images=lambda model: model == "vision-model",
        system_extras=lambda: "FORMA RULES",
    )

    plain = cast(list[dict[str, Any]], messages)
    previews = [m for m in plain if m.get("tool_preview")]
    assert len(previews) == 3
    assert (
        plain.index(previews[0])
        == plain.index(next(m for m in plain if m.get("tool_call_id") == "c1")) + 1
    )
    images = [part for m in previews for part in m["content"] if part["type"] == "image_url"]
    assert len(images) == 2
    assert chat_loop.TOOL_PREVIEW_PLACEHOLDER in json.dumps(previews[0])
    assert cast(dict[str, Any], sent[-1][0])["content"] == "base\n\nFORMA RULES"
    assert plain[0]["content"] == "base"
    assert agent_loop.turn_index_of(messages) == 1


def test_previews_are_dropped_when_the_model_does_not_accept_images():
    runtime = _Runtime(
        {
            "mcp__forma__show_scene": _tool(
                "mcp__forma__show_scene", lambda **_: ToolResult("scene text", (IMAGE,)), True
            )
        }
    )
    messages: list[ChatCompletionMessageParam] = [{"role": "user", "content": "go"}]

    _run(
        messages,
        runtime,
        [_call("mcp__forma__show_scene", "c1"), _text("done")],
        accepts_images=lambda _model: False,
    )

    assert not any(m.get("tool_preview") for m in messages)
    assert any(m.get("content") == "scene text" for m in messages)


def test_stored_previews_are_not_sent_to_a_model_without_image_input():
    messages: list[ChatCompletionMessageParam] = [
        {"role": "user", "content": "go"},
        chat_loop.tool_preview_message("mcp__forma__show_scene", [IMAGE]),
        {"role": "assistant", "content": "ok"},
        {"role": "user", "content": "again"},
    ]

    _, sent = _run(messages, _Runtime({}), [_text("done")], accepts_images=lambda _m: False)

    assert IMAGE not in json.dumps(sent[0])
    assert IMAGE in json.dumps(messages)


def test_compression_summaries_never_contain_preview_pixels():
    messages: list[ChatCompletionMessageParam] = [
        chat_loop.tool_preview_message("mcp__forma__show_scene", [IMAGE])
    ]

    redacted = json.dumps(chat_loop._without_attachments(messages))  # pyright: ignore[reportPrivateUsage]

    assert IMAGE not in redacted
    assert "tool_preview" not in redacted


def test_session_history_hides_tool_previews_from_the_client():
    from fastapi.testclient import TestClient

    import server

    path = sessions.session_path("preview-session")
    sessions.save_session(
        path,
        [
            {"role": "user", "content": "go"},
            chat_loop.tool_preview_message("mcp__forma__show_scene", [IMAGE]),
        ],
    )

    with TestClient(server.app) as client:
        history = client.get("/sessions/preview-session").json()

    assert history == [{"role": "user", "content": "go"}]
