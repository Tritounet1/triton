"""Shared agentic-loop building blocks used by both entry points (main.py's
CLI and triton.api's HTTP/SSE API, both through llm/agent_loop.py) and by
orchestrator.py's multi-agent
subtasks: building the system message, timing/logging model calls, and
compressing history once it grows too large. Kept independent of any
particular I/O model (no Rich, no FastAPI) so it can be reused as-is."""

import json
import time
import traceback
from collections.abc import Iterator
from typing import cast

from openai.types.chat import (
    ChatCompletionMessageParam,
    ChatCompletionMessageToolCallUnion,
    ChatCompletionMessageToolCallUnionParam,
    ChatCompletionToolParam,
)

from triton.llm.api import ChatResult, call_chat, get_model, stream_chat
from triton.llm.pricing import estimate_cost
from triton.storage import telemetry
from triton.storage.logs import log_event
from triton.storage.memory import load_global_memory
from triton.storage.projects import Project, load_project_memory
from triton.storage.sessions import load_session_memory
from triton.storage.settings import load_telemetry_capture_payloads

SYSTEM_PROMPT = "You are a concise and clear assistant."
# raised from 10, then from 25: a single non-trivial task (e.g. scaffolding
# a whole small app - one real conversation needed 20+ tool calls just to
# get a Next.js project past `pnpm build`) can genuinely need this many,
# and the length-truncation retry in run_agent_loop also spends an
# iteration each time it happens. Kept generous on purpose: the real
# safety net against a genuinely stuck loop is run_agent_loop's own
# MAX_CONSECUTIVE_TOOL_ERRORS, not this count - a long but successful task
# shouldn't need a manual "Continue" click partway through.
MAX_ITERATIONS = 100


def build_system_message(
    session_id: str, project: Project | None = None
) -> ChatCompletionMessageParam:
    """Builds the initial system message for a new conversation, scoping it
    to a project's folder when it belongs to one, and appending memory from
    all three tiers: global (shared by every conversation - storage/
    memory.py, written only through the /remember global command, never by
    the model itself), project-scoped (shared by every conversation in the
    same project - storage/projects.py, written by the remember tool),
    and session-scoped (private to this one conversation - storage/
    sessions.py, written by the remember tool too, only relevant without
    a project since a project's conversations share its memory instead)."""
    content = SYSTEM_PROMPT
    if project is not None:
        content += (
            f"\n\nYou are working inside the project folder: {project.folder_path}\n"
            "Always use absolute paths starting with this folder for file operations "
            "(read_file, write_file, edit_file, grep, glob, delete_file, move_file, "
            "git_status, git_diff, git_commit, git_log, git_branch, git_checkout, "
            "git_push, run_tests). This is enforced: a path "
            "outside this folder will be rejected, not just discouraged."
        )
    else:
        content += (
            "\n\nNo project is selected for this conversation: read_file, write_file, "
            "edit_file, delete_file, move_file, grep, glob, git_status, git_diff, "
            "git_commit, git_log, git_branch, git_checkout, git_push, "
            "run_shell, run_tests, run_code, and start_background_task "
            "are all unavailable - they need a project folder to be scoped to, and "
            "calling one will just return an error explaining this. If the user wants "
            "to work with local files or run commands, tell them to select or create "
            "a project first instead of retrying these tools."
        )

    global_memory = load_global_memory()
    if global_memory:
        content += f"\n\nFacts remembered (shared across all conversations):\n{global_memory}"

    if project is not None:
        scoped_memory = load_project_memory(project.id)
        scope_label = "shared across every conversation in this project"
    else:
        scoped_memory = load_session_memory(session_id)
        scope_label = "remembered in this conversation"
    if scoped_memory:
        content += f"\n\nFacts {scope_label}:\n{scoped_memory}"

    return {"role": "system", "content": content}


TOOL_PREVIEW_KEY = "tool_preview"
MAX_TOOL_PREVIEWS = 2
TOOL_PREVIEW_PLACEHOLDER = "[older tool preview image omitted]"


def is_tool_preview(message: object) -> bool:
    return isinstance(message, dict) and bool(
        cast(dict[str, object], message).get(TOOL_PREVIEW_KEY)
    )


def tool_preview_message(tool_name: str, images: list[str]) -> ChatCompletionMessageParam:
    parts: list[dict[str, object]] = [
        {"type": "text", "text": f"Image preview returned by {tool_name}:"}
    ]
    parts.extend({"type": "image_url", "image_url": {"url": image}} for image in images)
    return cast(
        ChatCompletionMessageParam,
        {"role": "user", "content": parts, TOOL_PREVIEW_KEY: True},
    )


def _without_preview_images(message: ChatCompletionMessageParam) -> ChatCompletionMessageParam:
    content = message.get("content")
    if not isinstance(content, list):
        return message
    parts: list[object] = []
    for part in cast(list[object], content):
        if isinstance(part, dict) and cast(dict[str, object], part).get("type") == "image_url":
            parts.append({"type": "text", "text": TOOL_PREVIEW_PLACEHOLDER})
        else:
            parts.append(part)
    return cast(ChatCompletionMessageParam, {**message, "content": parts})


def _has_preview_image(message: ChatCompletionMessageParam) -> bool:
    content = message.get("content")
    return isinstance(content, list) and any(
        isinstance(part, dict) and cast(dict[str, object], part).get("type") == "image_url"
        for part in cast(list[object], content)
    )


def limit_tool_previews(
    messages: list[ChatCompletionMessageParam], keep: int = MAX_TOOL_PREVIEWS
) -> list[ChatCompletionMessageParam]:
    with_images = [
        index
        for index, message in enumerate(messages)
        if is_tool_preview(message) and _has_preview_image(message)
    ]
    stale = set(with_images[: max(len(with_images) - keep, 0)])
    if not stale:
        return messages
    return [
        _without_preview_images(message) if index in stale else message
        for index, message in enumerate(messages)
    ]


def with_system_extras(
    messages: list[ChatCompletionMessageParam], extras: str | None
) -> list[ChatCompletionMessageParam]:
    if not extras or not messages or messages[0].get("role") != "system":
        return messages
    content = messages[0].get("content")
    if not isinstance(content, str):
        return messages
    first = cast(ChatCompletionMessageParam, {**messages[0], "content": f"{content}\n\n{extras}"})
    return [first, *messages[1:]]


# rough approximation: no real tokenizer, estimated from the size of the
# history's json (1 token ~= 4 characters, very approximate)
MAX_CONTEXT_CHARS = 8000
KEEP_RECENT_TURNS = 3


def to_tool_call_params(
    tool_calls: list[ChatCompletionMessageToolCallUnion],
) -> list[ChatCompletionMessageToolCallUnionParam]:
    """Converts tool calls received from the API to the format expected as
    input, so they can be put back into the message history."""
    params: list[ChatCompletionMessageToolCallUnionParam] = []
    for tool_call in tool_calls:
        if tool_call.type != "function":
            continue
        params.append(
            {
                "id": tool_call.id,
                "type": "function",
                "function": {
                    "name": tool_call.function.name,
                    "arguments": tool_call.function.arguments,
                },
            }
        )
    return params


def timed_call_chat(
    messages: list[ChatCompletionMessageParam],
    tools: list[ChatCompletionToolParam] | None = None,
    reasoning_effort: str | None = None,
) -> ChatResult:
    """Calls the model, timing the call and logging it."""
    start = time.perf_counter()
    reply = call_chat(messages, tools=tools, reasoning_effort=reasoning_effort)
    duration = time.perf_counter() - start

    log_event(
        type="model_call",
        model=reply.model,
        prompt_tokens=reply.prompt_tokens,
        completion_tokens=reply.completion_tokens,
        total_tokens=reply.total_tokens,
        tool_calls=len(reply.tool_calls),
        duration_seconds=round(duration, 3),
        cost_usd=estimate_cost(reply.model, reply.prompt_tokens, reply.completion_tokens),
    )
    return reply


def timed_stream_chat(
    messages: list[ChatCompletionMessageParam],
    tools: list[ChatCompletionToolParam] | None = None,
    model: str | None = None,
    session_id: str | None = None,
    project_id: str | None = None,
    reasoning_effort: str | None = None,
    trace: dict[str, object] | None = None,
) -> Iterator[str | ChatResult]:
    """Streaming version of timed_call_chat: relays text chunks as they
    arrive, and logs the call once the final ChatResult is received.
    `model` overrides the currently selected model for this call only
    (see stream_chat). `session_id`, logged alongside every other field
    here, is what the /cost command's GET /sessions/{id}/cost endpoint
    filters model_call events by - omit it (as every caller except
    llm/agent_loop.py's run_agent_loop does) and this call is simply left out of
    any per-conversation cost total. `project_id` is persisted directly too,
    so the global cost dashboard keeps the original attribution even if the
    project is later deleted and its session marker is cleared."""
    started_at = time.time()
    start = time.perf_counter()
    trace_fields = trace or {}
    pending_id = telemetry.record(
        "model_call",
        in_progress=True,
        started_at=started_at,
        name=model or get_model(),
        status="streaming",
        session_id=session_id,
        turn_id=_trace_text(trace_fields, "turn_id"),
        request_id=_trace_text(trace_fields, "request_id"),
        project_id=project_id,
        data={
            "reasoning_effort": reasoning_effort,
            "message_count": len(messages),
            "context_chars": estimate_size(messages),
            **trace_fields,
        },
    )
    try:
        stream = stream_chat(messages, tools=tools, model=model, reasoning_effort=reasoning_effort)
        for event in stream:
            if isinstance(event, str):
                yield event
                continue
            _log_model_call(
                event,
                messages=messages,
                tools=tools,
                session_id=session_id,
                project_id=project_id,
                reasoning_effort=reasoning_effort,
                trace=trace_fields,
                started_at=started_at,
                duration=time.perf_counter() - start,
                telemetry_id=pending_id,
            )
            yield event
    except Exception as exc:
        telemetry.finish(
            pending_id,
            level="error",
            status="error",
            message=f"{type(exc).__name__}: {exc}",
            data={"error_type": type(exc).__name__, "traceback": traceback.format_exc()},
        )
        raise
    except GeneratorExit:
        telemetry.finish(pending_id, level="warning", status="aborted")
        raise


def _trace_text(trace: dict[str, object], key: str) -> str | None:
    value = trace.get(key)
    return value if isinstance(value, str) else None


def _log_model_call(
    event: ChatResult,
    *,
    messages: list[ChatCompletionMessageParam],
    tools: list[ChatCompletionToolParam] | None,
    session_id: str | None,
    project_id: str | None,
    reasoning_effort: str | None,
    trace: dict[str, object],
    started_at: float,
    duration: float,
    telemetry_id: int | None,
) -> None:
    empty = event.content is None and not event.tool_calls
    log_event(
        telemetry_id=telemetry_id,
        type="model_call",
        session_id=session_id,
        project_id=project_id,
        model=event.model,
        prompt_tokens=event.prompt_tokens,
        completion_tokens=event.completion_tokens,
        total_tokens=event.total_tokens,
        tool_calls=len(event.tool_calls),
        duration_seconds=round(duration, 3),
        cost_usd=estimate_cost(event.model, event.prompt_tokens, event.completion_tokens),
        started_at=started_at,
        level="warning" if empty or event.finish_reason == "length" else "info",
        finish_reason=event.finish_reason,
        reasoning_effort=reasoning_effort,
        reasoning_tokens=event.reasoning_tokens,
        reasoning_chars=len(event.reasoning or ""),
        content_chars=len(event.content or ""),
        first_token_seconds=None
        if event.first_chunk_seconds is None
        else round(event.first_chunk_seconds, 3),
        attempts=event.attempts,
        generation_id=event.generation_id,
        provider=event.provider,
        provider_cost_usd=event.provider_cost,
        message_count=len(messages),
        context_chars=estimate_size(messages),
        tool_names=[call.function.name for call in event.tool_calls if call.type == "function"],
        turn_id=trace.get("turn_id"),
        request_id=trace.get("request_id"),
        iteration=trace.get("iteration"),
        request_payload=_request_payload(messages, tools, reasoning_effort),
        response_payload=_response_payload(event),
    )


def _request_payload(
    messages: list[ChatCompletionMessageParam],
    tools: list[ChatCompletionToolParam] | None,
    reasoning_effort: str | None,
) -> dict[str, object] | None:
    if not load_telemetry_capture_payloads():
        return None
    return {
        "messages": _without_attachments(messages),
        "tools": [tool["function"]["name"] for tool in tools or []],
        "reasoning_effort": reasoning_effort,
    }


def _response_payload(result: ChatResult) -> dict[str, object]:
    return {
        "content": result.content,
        "reasoning": result.reasoning,
        "tool_calls": [
            {"id": call.id, "name": call.function.name, "arguments": call.function.arguments}
            for call in result.tool_calls
            if call.type == "function"
        ],
    }


def estimate_size(messages: list[ChatCompletionMessageParam]) -> int:
    # Generated images are retained in session JSON for the UI, but they are
    # not conversational context. Counting their base64 payload here would
    # trigger an immediate, enormous history compression after one image.
    return len(json.dumps(_without_attachments(messages)))


def turn_start_indices(messages: list[ChatCompletionMessageParam]) -> list[int]:
    """Indices of "user" messages in the history: each one marks the start of a turn."""
    return [i for i, m in enumerate(messages) if m["role"] == "user" and not is_tool_preview(m)]


def _without_attachments(
    messages: list[ChatCompletionMessageParam],
) -> list[ChatCompletionMessageParam]:
    """Replaces embedded image/file data (data: URIs, easily hundreds of KB
    to several MB each - see build_user_content in api/chat.py) with a short
    placeholder. The summary only needs to know an attachment was there,
    not its actual bytes: without this, summarizing a batch of old turns
    that happened to include an image/PDF re-sends that attachment in full
    as part of the "please summarize this" prompt, turning the compression
    step meant to shrink a conversation into a single call bigger than the
    thing it's compressing (found via a real ~900k-token, ~1-minute
    compression call, hours after a PDF was attached, once enough later
    messages finally pushed the history over MAX_CONTEXT_CHARS)."""
    redacted: list[ChatCompletionMessageParam] = []
    for message in messages:
        generated_images = message.get("generated_images")
        # `generated_images` is Triton-only history metadata, never a field
        # the provider should receive. Preserve one small factual marker for
        # a future summary instead of its potentially multi-megabyte pixels.
        clean_message = {
            key: value
            for key, value in message.items()
            if key not in {"model", "generated_images", TOOL_PREVIEW_KEY}
        }
        if generated_images and not clean_message.get("content"):
            clean_message["content"] = "[image generated for the preceding user prompt]"
        content = clean_message.get("content")
        if not isinstance(content, list):
            redacted.append(cast("ChatCompletionMessageParam", clean_message))
            continue
        new_parts: list[object] = []
        for part in content:
            if not isinstance(part, dict):
                new_parts.append(part)
            elif part.get("type") == "image_url":
                new_parts.append({"type": "text", "text": "[image attachment omitted]"})
            elif part.get("type") == "file":
                filename = cast(dict[str, object], part.get("file", {})).get("filename", "document")
                new_parts.append({"type": "text", "text": f"[file attachment omitted: {filename}]"})
            else:
                new_parts.append(part)
        redacted.append(cast("ChatCompletionMessageParam", {**clean_message, "content": new_parts}))
    return redacted


def summarize(old_messages: list[ChatCompletionMessageParam]) -> str:
    transcript = json.dumps(_without_attachments(old_messages), ensure_ascii=False, indent=2)
    summary_request: list[ChatCompletionMessageParam] = [
        {
            "role": "system",
            "content": "you summarize a conversation concisely, keeping the important facts, "
            "decisions, and tool results.",
        },
        {"role": "user", "content": f"summarize this conversation:\n\n{transcript}"},
    ]
    result = timed_call_chat(summary_request, reasoning_effort="low")
    return result.content or "(empty summary)"


def compress_history_if_needed(
    messages: list[ChatCompletionMessageParam],
    force: bool = False,
) -> tuple[list[ChatCompletionMessageParam], str | None]:
    """Core compression logic, with no dependency on Rich (reused by the
    API). Summarizes the oldest turns if the history exceeds a threshold,
    keeping the system prompt and the most recent turns intact (so an
    assistant/tool_calls pair is never cut in the middle). Returns the
    history (unchanged or compressed) and a message to log, if compression
    happened. `force=True` (the /compact command - see api/sessions.py's POST
    /sessions/{id}/compact) skips the size check below and always
    summarizes the oldest turns, as long as there are enough of them to
    leave KEEP_RECENT_TURNS untouched."""
    if not force and estimate_size(messages) <= MAX_CONTEXT_CHARS:
        return messages, None

    turns = turn_start_indices(messages)
    if len(turns) <= KEEP_RECENT_TURNS:
        return messages, None

    cutoff = turns[-KEEP_RECENT_TURNS]
    system_message = messages[0]
    old_messages = messages[1:cutoff]
    recent_messages = messages[cutoff:]

    summary = summarize(old_messages)

    compressed = [
        system_message,
        {"role": "system", "content": f"summary of the previous exchanges: {summary}"},
        *recent_messages,
    ]
    return compressed, f"history compressed: {len(old_messages)} messages summarized into 1"
