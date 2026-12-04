import json
import time
import traceback
import uuid
from collections.abc import Callable, Generator, Iterator
from dataclasses import dataclass
from typing import Protocol, cast

from openai import APIError
from openai.types.chat import (
    ChatCompletionMessageFunctionToolCall,
    ChatCompletionMessageParam,
    ChatCompletionToolParam,
)

from triton.llm.api import ChatResult, get_model, is_transient_error
from triton.llm.chat_loop import (
    MAX_ITERATIONS,
    MAX_TOOL_PREVIEWS,
    compress_history_if_needed,
    estimate_size,
    is_tool_preview,
    limit_tool_previews,
    timed_stream_chat,
    to_tool_call_params,
    tool_preview_message,
    with_system_extras,
)
from triton.llm.pricing import estimate_cost
from triton.storage import telemetry
from triton.storage.logs import log_event
from triton.storage.projects import Project
from triton.storage.sessions import allow_always, is_yolo_enabled, load_always_allowed
from triton.tools import WRITE_TOOL_NAMES, Tool, enforce_project_sandbox, tool_result_images

# stops the agentic loop once this many tool calls in a row have failed -
# a stronger "genuinely stuck" signal than a plain iteration count, catching
# it well before MAX_ITERATIONS (deliberately generous - see chat_loop.py).
# Not reset per iteration: a streak spanning several model calls is exactly
# the case this exists to catch.
MAX_CONSECUTIVE_TOOL_ERRORS = 6

# same idea, for a reply with neither content nor a tool call
# (run_agent_loop's "if reply.content is None" branch) - kept lower than
# MAX_CONSECUTIVE_TOOL_ERRORS since each attempt here is a full model
# round-trip (occasionally slow - a real one took 74s), not a cheap check.
MAX_CONSECUTIVE_EMPTY_REPLIES = 4

SNAPSHOT_CREATED_MESSAGE = (
    "Point de restauration créé pour ce message : "
    "l'état actuel du dossier du projet vient d'être sauvegardé. "
    "Utilise /undo pour y revenir si besoin."
)
SNAPSHOT_FINALIZED_MESSAGE = (
    "Sauvegarde interne finalisée : ce changement peut maintenant être "
    "restauré depuis l'historique."
)


@dataclass(frozen=True)
class TextDelta:
    text: str


@dataclass(frozen=True)
class Info:
    message: str


@dataclass(frozen=True)
class ModelCallStarted:
    iteration: int


@dataclass(frozen=True)
class ModelReplied:
    iteration: int
    reply: ChatResult


@dataclass(frozen=True)
class ConfirmationRequired:
    confirmation_id: str
    tool: str
    args: dict[str, object]


@dataclass(frozen=True)
class ToolCallFinished:
    tool: str
    args: dict[str, object]
    result: str
    model: str
    duration_seconds: float


@dataclass(frozen=True)
class LoopError:
    message: str


@dataclass(frozen=True)
class Done:
    reply: ChatResult


AgentEvent = (
    TextDelta
    | Info
    | ModelCallStarted
    | ModelReplied
    | ConfirmationRequired
    | ToolCallFinished
    | LoopError
    | Done
)


@dataclass(frozen=True)
class ConfirmationDecision:
    approved: bool
    remember: bool = False
    approved_paths: set[str] | None = None


class PendingApproval(Protocol):
    def wait(self) -> ConfirmationDecision | None: ...


class Confirmer(Protocol):
    def request(
        self, confirmation_id: str, tool: str, args: dict[str, object]
    ) -> PendingApproval: ...


class ToolArgumentError(Exception):
    pass


class ToolRuntime(Protocol):
    @property
    def project(self) -> Project | None: ...

    @property
    def remote_workspace(self) -> bool: ...

    def schemas(self) -> list[ChatCompletionToolParam]: ...

    def resolve(self, name: str) -> Tool | None: ...

    def prepare_args(self, name: str, args: dict[str, object]) -> dict[str, object]: ...

    def unavailable_reason(self, name: str) -> str | None: ...

    def invoke(self, tool: Tool, name: str, args: dict[str, object]) -> str: ...

    def ensure_snapshot(self, turn_index: int) -> bool: ...

    def finalize_snapshot(self, turn_index: int) -> bool: ...


def is_tool_error(result: str) -> bool:
    """Same convention the frontend infers a failed tool call from, with no
    separate status field (see App.tsx's toolCallStatus) - plus "unknown
    tool: ...", which the frontend never sees live: that's exactly the
    stuck-in-a-loop case MAX_CONSECUTIVE_TOOL_ERRORS exists to catch."""
    return (
        result.startswith("error")
        or result.startswith("unknown tool:")
        or result.startswith("action denied")
    )


def _trace_str(trace: dict[str, object], key: str) -> str | None:
    value = trace.get(key)
    return value if isinstance(value, str) else None


def turn_index_of(messages: list[ChatCompletionMessageParam]) -> int:
    """Which turn `messages` is currently on (the nth "user" message,
    1-based) - the write-tool safety net's snapshot key
    (tools/snapshot.py's ensure_snapshot), so a restore point exists per
    turn. Must be called on the full, uncompressed history:
    compress_history_if_needed can collapse old turns into one system
    message, undercounting turns if called after it runs."""
    return sum(1 for m in messages if m.get("role") == "user" and not is_tool_preview(m))


def _only_approved_edits(args: dict[str, object], approved_paths: set[str]) -> dict[str, object]:
    edits = args.get("edits")
    return {
        **args,
        "edits": [
            edit
            for edit in (edits if isinstance(edits, list) else [])
            if isinstance(edit, dict) and edit.get("path") in approved_paths
        ],
    }


@dataclass(frozen=True)
class ToolCallOutcome:
    result: str
    wrote: bool


def execute_tool_call(
    tool_call: ChatCompletionMessageFunctionToolCall,
    *,
    session_id: str,
    runtime: ToolRuntime,
    confirmer: Confirmer,
    turn_index: int,
    model: str,
    force_yolo: bool = False,
    trace: dict[str, object] | None = None,
) -> Generator[AgentEvent, None, ToolCallOutcome]:
    wrote = False
    name = tool_call.function.name
    duration = 0.0
    args: dict[str, object] = {}
    started_at = time.time()
    approval_wait = 0.0
    approval: str | None = None
    trace = trace or {}
    telemetry_id = telemetry.record(
        "tool_call",
        in_progress=True,
        started_at=started_at,
        name=name,
        status="running",
        session_id=session_id,
        turn_id=_trace_str(trace, "turn_id"),
        request_id=_trace_str(trace, "request_id"),
        project_id=_trace_str(trace, "project_id"),
        data={"iteration": trace.get("iteration"), "tool_call_id": tool_call.id, "model": model},
    )

    try:
        try:
            args = json.loads(tool_call.function.arguments)
        except json.JSONDecodeError:
            result = f"error: invalid arguments ({tool_call.function.arguments})"
        else:
            tool = runtime.resolve(name)
            try:
                args = runtime.prepare_args(name, args)
            except ToolArgumentError as exc:
                sandbox_error = f"error: {exc}"
            else:
                sandbox_error = enforce_project_sandbox(
                    name,
                    args,
                    runtime.project,
                    remote_workspace=runtime.remote_workspace,
                    trusted=tool is not None and tool.trusted,
                )

            # snapshot before the write actually runs, not after
            # approval below - harmless even if this call ends up
            # denied, and it guarantees the safety net is in place
            # before any write from this turn could land (see
            # tools/snapshot.py). ensure_snapshot only returns true
            # the one time this turn's snapshot is actually taken -
            # surfaced here rather than only in the project file
            # panel, which required knowing the feature existed.
            if (
                sandbox_error is None
                and tool is not None
                and name in WRITE_TOOL_NAMES
                and runtime.ensure_snapshot(turn_index)
            ):
                yield Info(SNAPSHOT_CREATED_MESSAGE)

            unavailable = runtime.unavailable_reason(name)
            if unavailable is not None:
                result = unavailable
            elif sandbox_error is not None:
                result = sandbox_error
            elif tool is None:
                result = f"unknown tool: {name}"
            elif (
                tool.read_only
                or tool.trusted
                or name in load_always_allowed(session_id)
                or is_yolo_enabled(session_id)
                or force_yolo
            ):
                if name in WRITE_TOOL_NAMES:
                    wrote = True
                start = time.perf_counter()
                result = runtime.invoke(tool, name, args)
                duration = time.perf_counter() - start
            else:
                confirmation_id = str(uuid.uuid4())
                pending = confirmer.request(confirmation_id, name, args)

                yield ConfirmationRequired(confirmation_id, name, args)

                wait_start = time.perf_counter()
                decision = pending.wait()
                approval_wait = time.perf_counter() - wait_start
                approval = "approved" if decision is not None and decision.approved else "denied"

                if decision is not None and decision.approved:
                    if decision.remember:
                        allow_always(session_id, name)
                    if name in WRITE_TOOL_NAMES:
                        wrote = True
                    if name == "edit_file" and decision.approved_paths is not None:
                        args = _only_approved_edits(args, decision.approved_paths)
                    start = time.perf_counter()
                    result = runtime.invoke(tool, name, args)
                    duration = time.perf_counter() - start
                else:
                    result = "action denied by the user"
    except Exception as e:
        # a bug anywhere else in this per-call handling (sandbox
        # check, snapshot safety net, confirmation wait...) must
        # not silently kill the whole SSE stream - invoke_tool
        # already guards a tool's own fn(), same reasoning
        # covers the plumbing around it: surface one failed
        # tool call instead of a dropped connection with no
        # feedback (found via a real report of exactly that).
        result = f"error: unexpected failure handling {name} ({type(e).__name__}: {e})"

    yield ToolCallFinished(name, args, result, model, duration)

    failed = is_tool_error(result)
    log_event(
        type="tool_call",
        tool=name,
        args=args,
        result_preview=result[:300],
        result_chars=len(result),
        duration_seconds=round(duration, 3),
        session_id=session_id,
        started_at=started_at,
        level="warning" if failed else "info",
        status="error" if failed else "ok",
        message=result[:300] if failed else None,
        tool_call_id=tool_call.id,
        model=model,
        approval=approval,
        approval_wait_seconds=round(approval_wait, 3) if approval else None,
        total_seconds=round(time.time() - started_at, 3),
        wrote=wrote,
        turn_id=trace.get("turn_id"),
        request_id=trace.get("request_id"),
        iteration=trace.get("iteration"),
        project_id=trace.get("project_id"),
        telemetry_id=telemetry_id,
        request_payload={"arguments": tool_call.function.arguments, "args": args},
        response_payload={"result": result},
    )

    return ToolCallOutcome(result, wrote)


def _last_user_text(messages: list[ChatCompletionMessageParam]) -> str:
    for message in reversed(messages):
        if message.get("role") != "user" or is_tool_preview(message):
            continue
        content = message.get("content")
        if isinstance(content, str):
            return content
        if isinstance(content, list):
            return " ".join(
                str(part.get("text", ""))
                for part in content
                if isinstance(part, dict) and part.get("type") == "text"
            )
        return ""
    return ""


class TurnRecorder:
    def __init__(
        self,
        *,
        session_id: str,
        project_id: str | None,
        trace: dict[str, object],
        model: str,
        messages: list[ChatCompletionMessageParam],
    ) -> None:
        self.session_id = session_id
        self.project_id = project_id
        self.turn_id = _trace_str(trace, "turn_id")
        self.request_id = _trace_str(trace, "request_id")
        self.model_calls = 0
        self.tool_calls = 0
        self.tool_errors = 0
        self.prompt_tokens = 0
        self.completion_tokens = 0
        self.reasoning_tokens = 0
        self.cost = 0.0
        self.infos = 0
        self.error: str | None = None
        self.final: ChatResult | None = None
        self.models: list[str] = []
        self.finished = False
        user_text = _last_user_text(messages)
        self.event_id = telemetry.record(
            "turn",
            in_progress=True,
            name=model,
            status="running",
            session_id=session_id,
            turn_id=self.turn_id,
            request_id=self.request_id,
            project_id=project_id,
            message=user_text[:300] or None,
            data={
                "model": model,
                "turn_index": turn_index_of(messages),
                "message_count": len(messages),
                "context_chars": estimate_size(messages),
                "user_chars": len(user_text),
            },
            request_payload={"user_message": user_text},
        )

    def _record(self, kind: str, level: str, message: str, **data: object) -> None:
        telemetry.record(
            kind,
            level=level,
            session_id=self.session_id,
            turn_id=self.turn_id,
            request_id=self.request_id,
            project_id=self.project_id,
            message=message,
            data=data,
        )

    def observe(self, event: AgentEvent) -> None:
        match event:
            case ModelReplied(reply=reply):
                self.model_calls += 1
                self.prompt_tokens += reply.prompt_tokens
                self.completion_tokens += reply.completion_tokens
                self.reasoning_tokens += reply.reasoning_tokens
                cost = reply.provider_cost
                if cost is None:
                    cost = estimate_cost(reply.model, reply.prompt_tokens, reply.completion_tokens)
                self.cost += cost or 0.0
                if reply.model not in self.models:
                    self.models.append(reply.model)
            case ToolCallFinished(result=result):
                self.tool_calls += 1
                if is_tool_error(result):
                    self.tool_errors += 1
            case Info(message=message):
                self.infos += 1
                level = "warning" if "cut off" in message or "empty response" in message else "info"
                self._record("info", level, message)
            case ConfirmationRequired(tool=tool):
                self._record("confirmation", "info", f"accord demandé pour {tool}", tool=tool)
            case LoopError(message=message):
                self.error = message
                self._record("loop_error", "error", message)
            case Done(reply=reply):
                self.final = reply
            case _:
                pass

    def _summary(self) -> dict[str, object]:
        return {
            "model_calls": self.model_calls,
            "tool_calls": self.tool_calls,
            "tool_errors": self.tool_errors,
            "prompt_tokens": self.prompt_tokens,
            "completion_tokens": self.completion_tokens,
            "reasoning_tokens": self.reasoning_tokens,
            "total_tokens": self.prompt_tokens + self.completion_tokens,
            "cost_usd": round(self.cost, 6),
            "models": self.models,
            "infos": self.infos,
            "error": self.error,
            "reply_chars": len(self.final.content or "") if self.final else 0,
        }

    def finish(self, outcome: str | None = None) -> None:
        if self.finished:
            return
        self.finished = True
        if outcome is None:
            outcome = "error" if self.error else "done" if self.final else "cancelled"
        level = {"done": "info", "error": "error", "exception": "error"}.get(outcome, "warning")
        telemetry.finish(
            self.event_id,
            level=level,
            name=self.models[-1] if self.models else None,
            status=outcome,
            data=self._summary(),
            response_payload={"reply": self.final.content if self.final else None},
        )

    def fail(self, exc: Exception) -> None:
        trace_text = traceback.format_exc()
        self.error = f"{type(exc).__name__}: {exc}"
        telemetry.record(
            "exception",
            level="error",
            name=type(exc).__name__,
            status="exception",
            session_id=self.session_id,
            turn_id=self.turn_id,
            request_id=self.request_id,
            project_id=self.project_id,
            message=self.error,
            data={"where": "agent_loop", "traceback": trace_text},
        )
        self.finish("exception")


def run_agent_loop(
    messages: list[ChatCompletionMessageParam],
    *,
    session_id: str,
    project_id: str | None,
    runtime: ToolRuntime,
    confirmer: Confirmer,
    persist: Callable[[list[ChatCompletionMessageParam]], None],
    compress: Callable[
        [list[ChatCompletionMessageParam]],
        tuple[list[ChatCompletionMessageParam], str | None],
    ] = compress_history_if_needed,
    model: str | None = None,
    force_yolo: bool = False,
    is_cancelled: Callable[[], bool] | None = None,
    on_loop_exit: Callable[[], None] | None = None,
    system_extras: Callable[[], str | None] | None = None,
    accepts_images: Callable[[str], bool] | None = None,
    turn_id: str | None = None,
    request_id: str | None = None,
) -> Iterator[AgentEvent]:
    trace: dict[str, object] = {
        "turn_id": turn_id or uuid.uuid4().hex,
        "request_id": request_id,
        "project_id": project_id,
    }
    recorder = TurnRecorder(
        session_id=session_id,
        project_id=project_id,
        trace=trace,
        model=model or get_model(),
        messages=messages,
    )
    try:
        for event in _agent_loop(
            messages,
            session_id=session_id,
            project_id=project_id,
            runtime=runtime,
            confirmer=confirmer,
            persist=persist,
            compress=compress,
            model=model,
            force_yolo=force_yolo,
            is_cancelled=is_cancelled,
            on_loop_exit=on_loop_exit,
            system_extras=system_extras,
            accepts_images=accepts_images,
            trace=trace,
        ):
            recorder.observe(event)
            yield event
    except GeneratorExit:
        recorder.finish("disconnected")
        raise
    except Exception as exc:
        recorder.fail(exc)
        yield LoopError(f"erreur interne de Triton ({type(exc).__name__}) : {exc}")
    else:
        recorder.finish()


def _agent_loop(
    messages: list[ChatCompletionMessageParam],
    *,
    session_id: str,
    project_id: str | None,
    runtime: ToolRuntime,
    confirmer: Confirmer,
    persist: Callable[[list[ChatCompletionMessageParam]], None],
    compress: Callable[
        [list[ChatCompletionMessageParam]],
        tuple[list[ChatCompletionMessageParam], str | None],
    ],
    model: str | None,
    force_yolo: bool,
    is_cancelled: Callable[[], bool] | None,
    on_loop_exit: Callable[[], None] | None,
    system_extras: Callable[[], str | None] | None,
    accepts_images: Callable[[str], bool] | None,
    trace: dict[str, object],
) -> Iterator[AgentEvent]:
    def images_accepted(model_id: str) -> bool:
        return accepts_images is not None and accepts_images(model_id)

    # computed before compression can collapse old turns away - see
    # turn_index_of's own docstring
    turn_index = turn_index_of(messages)

    compress_started = time.time()
    size_before = estimate_size(messages)
    count_before = len(messages)
    compressed, compress_message = compress(messages)
    messages[:] = compressed
    if compress_message:
        summary = compressed[1].get("content") if len(compressed) > 1 else None
        telemetry.record(
            "compression",
            started_at=compress_started,
            name="history",
            status="compressed",
            session_id=session_id,
            turn_id=_trace_str(trace, "turn_id"),
            request_id=_trace_str(trace, "request_id"),
            project_id=project_id,
            message=compress_message,
            data={
                "messages_before": count_before,
                "messages_after": len(compressed),
                "chars_before": size_before,
                "chars_after": estimate_size(compressed),
            },
            response_payload={"summary": summary},
        )
        yield Info(compress_message)

    iteration = 0
    done = False
    cancelled = False
    # the "before" point is taken right before the first write. Once the
    # turn ends, this flag lets us capture its final state too, so history
    # shows an immutable internal commit rather than a diff against the
    # ever-changing current disk state.
    turn_has_write = False
    consecutive_tool_errors = 0
    consecutive_empty_replies = 0
    reasoning_effort: str | None = None

    while iteration < MAX_ITERATIONS and not done:
        if is_cancelled is not None and is_cancelled():
            cancelled = True
            break
        iteration += 1
        reply: ChatResult | None = None

        yield ModelCallStarted(iteration)
        model_messages = messages
        if any(is_tool_preview(message) for message in messages):
            model_messages = limit_tool_previews(
                messages, MAX_TOOL_PREVIEWS if images_accepted(model or get_model()) else 0
            )
        model_messages = with_system_extras(
            model_messages, system_extras() if system_extras is not None else None
        )
        try:
            for event in timed_stream_chat(
                model_messages,
                tools=runtime.schemas(),
                model=model,
                session_id=session_id,
                project_id=project_id,
                reasoning_effort=reasoning_effort,
                trace={**trace, "iteration": iteration},
            ):
                if isinstance(event, str):
                    yield TextDelta(event)
                else:
                    reply = event
        except APIError as exc:
            # llm/api.py's own retrying already retried a transient failure
            # (network error, rate limit, 5xx) with backoff before giving
            # up - what reaches here is either that budget exhausted, a
            # failure after content had already started streaming (unsafe
            # to silently retry - see stream_chat's docstring), or a
            # non-transient error (bad key, wrong model...). Surfaced as a
            # normal chat error rather than crashing the SSE response
            # uncaught. The exception type is included/logged so a
            # transient blip is distinguishable from an actionable one.
            log_event(
                type="model_call_error",
                record_telemetry=False,
                session_id=session_id,
                error_type=type(exc).__name__,
                transient=is_transient_error(exc),
                message=str(exc),
            )
            yield LoopError(f"l'appel au modèle a échoué ({type(exc).__name__}) : {exc}")
            done = True
            continue

        assert reply is not None
        yield ModelReplied(iteration, reply)

        if reply.tool_calls or reply.content is not None:
            consecutive_empty_replies = 0
            reasoning_effort = None

        if reply.tool_calls:
            messages.append(
                cast(
                    ChatCompletionMessageParam,
                    {
                        "role": "assistant",
                        "content": reply.content,
                        "tool_calls": to_tool_call_params(reply.tool_calls),
                        # A tool-call message is still a response from this
                        # model.  Persist it too: the desktop history uses
                        # this metadata to display the correct model avatar
                        # for a multi-step response, not Triton's fallback.
                        "model": reply.model,
                    },
                )
            )

            previews: list[tuple[str, list[str]]] = []
            for tool_call in reply.tool_calls:
                if tool_call.type != "function":
                    continue

                outcome = yield from execute_tool_call(
                    tool_call,
                    session_id=session_id,
                    runtime=runtime,
                    confirmer=confirmer,
                    turn_index=turn_index,
                    model=reply.model,
                    force_yolo=force_yolo,
                    trace={**trace, "iteration": iteration},
                )
                turn_has_write = turn_has_write or outcome.wrote
                result = outcome.result
                images = tool_result_images(result)
                if images:
                    previews.append((tool_call.function.name, list(images)))

                messages.append(
                    {"role": "tool", "tool_call_id": tool_call.id, "content": str(result)}
                )

                if is_tool_error(result):
                    consecutive_tool_errors += 1
                    if consecutive_tool_errors >= MAX_CONSECUTIVE_TOOL_ERRORS:
                        yield LoopError(
                            f"{consecutive_tool_errors} appels d'outils ont "
                            "échoué d'affilée - arrêt pour éviter une boucle bloquée "
                            "plutôt que de continuer à réessayer indéfiniment."
                        )
                        done = True
                        break
                else:
                    consecutive_tool_errors = 0

            if previews and images_accepted(model or get_model()):
                for tool_name, images in previews:
                    messages.append(tool_preview_message(tool_name, images))
                messages[:] = limit_tool_previews(messages, MAX_TOOL_PREVIEWS)

            continue

        if reply.content is None:
            # a reasoning model can burn its whole token budget on hidden
            # reasoning and hit finish_reason == "length" with nothing
            # visible - but a provider can also return a genuinely empty
            # completion with no exception raised at all (llm/api.py's
            # retrying never sees it - observed twice with
            # google/gemini-3.7-flash in one session). Both are recovered
            # the same way (nudge and retry), bounded by
            # MAX_CONSECUTIVE_EMPTY_REPLIES so a genuinely stuck model
            # doesn't retry forever - each attempt a full, sometimes slow
            # (one case took 74s) round-trip.
            consecutive_empty_replies += 1
            if consecutive_empty_replies > MAX_CONSECUTIVE_EMPTY_REPLIES:
                yield LoopError(
                    f"the model returned an empty response "
                    f"{consecutive_empty_replies} times in a row - giving up "
                    "instead of continuing to retry."
                )
                done = True
                continue
            if reply.finish_reason == "length":
                reasoning_effort = "low"
                yield Info(
                    "the model's response was cut off by the output length "
                    "limit before producing anything usable - asking it to continue "
                    "with less reasoning."
                )
                messages.append(
                    {
                        "role": "user",
                        "content": "Your last response was cut off by the output length "
                        "limit before it produced any visible content or tool call. "
                        "Continue, breaking the work into smaller steps if that's what "
                        "caused it (e.g. write large files in smaller edits).",
                    }
                )
            else:
                yield Info(
                    "the model returned an empty response - asking it to "
                    f"continue (attempt {consecutive_empty_replies}/"
                    f"{MAX_CONSECUTIVE_EMPTY_REPLIES})."
                )
                messages.append(
                    {
                        "role": "user",
                        "content": "Your last response was empty - no text, no tool call. "
                        "Please continue.",
                    }
                )
            continue

        messages.append(
            cast(
                ChatCompletionMessageParam,
                {"role": "assistant", "content": reply.content, "model": reply.model},
            )
        )
        yield Done(reply)
        done = True

    if on_loop_exit is not None:
        on_loop_exit()

    if not done and not cancelled:
        yield LoopError(f"limit of {MAX_ITERATIONS} iterations reached.")

    if turn_has_write and runtime.finalize_snapshot(turn_index):
        yield Info(SNAPSHOT_FINALIZED_MESSAGE)

    persist(messages)
