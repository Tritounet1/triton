"""Regression coverage for the finish_reason == "length" truncation bug:
before ChatResult tracked finish_reason at all, a reasoning model burning
its whole token budget on hidden reasoning (empty content, no tool call)
was indistinguishable from a genuinely empty/broken response, so
run_chat_stream (then in server.py) had no way to tell the two apart and retry.
stream_chat's chunk-accumulation loop is where that field is captured, so
that's what these tests pin down - with a fake stream, no network call."""

from types import SimpleNamespace

from openai.types.chat import ChatCompletionMessageFunctionToolCall

from triton.llm import api


def _chunk(
    model: str = "test-model",
    content: str | None = None,
    finish_reason: str | None = None,
    tool_call_delta=None,
    usage=None,
):
    delta = SimpleNamespace(content=content, tool_calls=tool_call_delta or [])
    choice = SimpleNamespace(delta=delta, finish_reason=finish_reason)
    return SimpleNamespace(model=model, choices=[choice], usage=usage)


def _usage(prompt: int, completion: int, total: int):
    return SimpleNamespace(prompt_tokens=prompt, completion_tokens=completion, total_tokens=total)


def _fake_stream(chunks):
    return SimpleNamespace(
        chat=SimpleNamespace(completions=SimpleNamespace(create=lambda **_kwargs: iter(chunks)))
    )


def test_normal_response_collects_content_and_finish_reason(monkeypatch):
    monkeypatch.setattr(api, "get_model", lambda: "test-model")
    chunks = [
        _chunk(content="Hello"),
        _chunk(content=", world"),
        _chunk(finish_reason="stop", usage=_usage(10, 5, 15)),
    ]
    monkeypatch.setattr(api, "_client", lambda: _fake_stream(chunks))

    events = list(api.stream_chat([{"role": "user", "content": "hi"}]))
    text_events = [e for e in events if isinstance(e, str)]
    result = events[-1]
    assert isinstance(result, api.ChatResult)

    assert "".join(text_events) == "Hello, world"
    assert result.content == "Hello, world"
    assert result.finish_reason == "stop"
    assert result.total_tokens == 15


def test_truncated_response_reports_length_with_no_content(monkeypatch):
    """The exact regressed scenario: a reasoning model burns its entire
    token budget with nothing visible produced yet."""
    monkeypatch.setattr(api, "get_model", lambda: "test-model")
    chunks = [_chunk(finish_reason="length", usage=_usage(8000, 100, 8100))]
    monkeypatch.setattr(api, "_client", lambda: _fake_stream(chunks))

    events = list(api.stream_chat([{"role": "user", "content": "hi"}]))
    result = events[-1]
    assert isinstance(result, api.ChatResult)

    assert result.content is None
    assert result.tool_calls == []
    assert result.finish_reason == "length"


def test_explicit_model_overrides_get_model(monkeypatch):
    """Used by server.py for a conversation with a per-session override
    set via the /model command - get_model() (the global default) must
    not be consulted at all when an explicit model is passed."""
    monkeypatch.setattr(
        api, "get_model", lambda: (_ for _ in ()).throw(AssertionError("should not be called"))
    )
    captured_kwargs = {}

    def fake_create(**kwargs):
        captured_kwargs.update(kwargs)
        return iter([_chunk(finish_reason="stop", usage=_usage(1, 1, 2))])

    monkeypatch.setattr(
        api,
        "_client",
        lambda: SimpleNamespace(
            chat=SimpleNamespace(completions=SimpleNamespace(create=fake_create))
        ),
    )

    list(api.stream_chat([{"role": "user", "content": "hi"}], model="override/model"))
    assert captured_kwargs["model"] == "override/model"


def test_tool_call_deltas_are_reassembled_across_chunks(monkeypatch):
    monkeypatch.setattr(api, "get_model", lambda: "test-model")
    first_delta = SimpleNamespace(
        index=0, id="call_1", function=SimpleNamespace(name="read_file", arguments='{"path')
    )
    second_delta = SimpleNamespace(
        index=0, id=None, function=SimpleNamespace(name=None, arguments='": "a.txt"}')
    )
    chunks = [
        _chunk(tool_call_delta=[first_delta]),
        _chunk(tool_call_delta=[second_delta], finish_reason="tool_calls"),
    ]
    monkeypatch.setattr(api, "_client", lambda: _fake_stream(chunks))

    events = list(api.stream_chat([{"role": "user", "content": "hi"}], tools=[]))
    result = events[-1]
    assert isinstance(result, api.ChatResult)

    assert len(result.tool_calls) == 1
    call = result.tool_calls[0]
    assert isinstance(call, ChatCompletionMessageFunctionToolCall)
    assert call.function.name == "read_file"
    assert call.function.arguments == '{"path": "a.txt"}'


def _capturing_client(captured_kwargs):
    def fake_create(**kwargs):
        captured_kwargs.update(kwargs)
        return iter([_chunk(finish_reason="stop", usage=_usage(1, 1, 2))])

    return lambda: SimpleNamespace(
        chat=SimpleNamespace(completions=SimpleNamespace(create=fake_create))
    )


def test_reasoning_effort_is_sent_to_openrouter(monkeypatch):
    monkeypatch.setattr(api, "get_model", lambda: "test-model")
    captured_kwargs = {}
    monkeypatch.setattr(api, "_client", _capturing_client(captured_kwargs))

    list(api.stream_chat([{"role": "user", "content": "hi"}], reasoning_effort="low"))

    assert captured_kwargs["extra_body"] == {"reasoning": {"effort": "low"}}


def test_no_reasoning_option_by_default(monkeypatch):
    monkeypatch.setattr(api, "get_model", lambda: "test-model")
    captured_kwargs = {}
    monkeypatch.setattr(api, "_client", _capturing_client(captured_kwargs))

    list(api.stream_chat([{"role": "user", "content": "hi"}]))

    assert "extra_body" not in captured_kwargs
    assert "tools" not in captured_kwargs
