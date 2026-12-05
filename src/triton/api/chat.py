import json
import time
import traceback
from collections.abc import Iterator
from pathlib import Path
from typing import cast

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse
from openai.types.chat import ChatCompletionMessageParam
from pydantic import BaseModel

from triton.api import state, turns
from triton.api.deps import (
    _require_profile_project_access,
    generate_conversation_title,
    resolve_session,
)
from triton.api.tool_runtime import (
    ServerToolRuntime,
    model_accepts_tool_images,
    trusted_server_instructions,
)
from triton.deployment import DeploymentProfile
from triton.llm.agent_loop import (
    AgentEvent,
    ConfirmationDecision,
    ConfirmationRequired,
    Done,
    Info,
    LoopError,
    TextDelta,
    ToolCallFinished,
    run_agent_loop,
)
from triton.llm.api import is_api_key_configured
from triton.llm.chat_loop import turn_start_indices
from triton.storage import telemetry
from triton.storage.logs import current_month_cost
from triton.storage.projects import get_project
from triton.storage.sessions import (
    load_session_model,
    load_session_project,
    save_session,
    save_session_model,
    save_title,
)
from triton.storage.settings import load_monthly_budget

router = APIRouter()


class Attachment(BaseModel):
    name: str = ""
    # a full data URL ("data:image/png;base64,...."), exactly what the
    # OpenAI/OpenRouter image_url.url field accepts - no server-side
    # decoding needed, it's forwarded to the model as-is.
    data_url: str


class ChatRequest(BaseModel):
    session_id: str | None = None
    message: str
    project_id: str | None = None
    attachments: list[Attachment] = []
    # this request only: unlike /model, never persisted as the
    # conversation-wide override.
    model: str | None = None
    # 1-based turn index (same convention as turn_index_of/ensure_snapshot):
    # when set, that turn and everything after it is dropped before
    # appending `message` as a fresh user turn (see truncate_before_turn).
    # Covers both editing an earlier message and regenerating the last
    # response - same operation from the server's perspective.
    edit_turn_index: int | None = None


class ConfirmRequest(BaseModel):
    confirmation_id: str
    approved: bool
    remember: bool = False
    approved_paths: list[str] | None = None


class CancelRequest(BaseModel):
    session_id: str


def sse(event: str, data: dict[str, object]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


CONFIRMATION_TIMEOUT_SECONDS = 30 * 60


class _PendingServerApproval:
    def __init__(self, confirmation_id: str) -> None:
        self._confirmation_id = confirmation_id
        self._pending = state.PendingConfirmation()
        state.PENDING_CONFIRMATIONS[confirmation_id] = self._pending

    def wait(self) -> ConfirmationDecision | None:
        got_response = self._pending.event.wait(timeout=CONFIRMATION_TIMEOUT_SECONDS)
        state.PENDING_CONFIRMATIONS.pop(self._confirmation_id, None)
        if not got_response:
            return None
        return ConfirmationDecision(
            approved=self._pending.approved,
            remember=self._pending.remember,
            approved_paths=self._pending.approved_paths,
        )


class ServerConfirmer:
    def request(
        self, confirmation_id: str, tool: str, args: dict[str, object]
    ) -> _PendingServerApproval:
        return _PendingServerApproval(confirmation_id)


def _sse_payload(event: AgentEvent) -> tuple[str, dict[str, object]] | None:
    match event:
        case TextDelta(text=text):
            return "token", {"text": text}
        case Info(message=message):
            return "info", {"message": message}
        case ConfirmationRequired(confirmation_id=confirmation_id, tool=tool, args=args):
            return "confirmation_required", {
                "confirmation_id": confirmation_id,
                "tool": tool,
                "args": args,
            }
        case ToolCallFinished(tool=tool, args=args, result=result, model=model):
            return "tool_call", {"tool": tool, "args": args, "result": result, "model": model}
        case LoopError(message=message):
            return "error", {"message": message}
        case Done(reply=reply):
            return "done", {
                "content": reply.content,
                "model": reply.model,
                "prompt_tokens": reply.prompt_tokens,
                "completion_tokens": reply.completion_tokens,
                "total_tokens": reply.total_tokens,
            }
        case _:
            return None


def run_chat_stream(
    session_path: Path,
    messages: list[ChatCompletionMessageParam],
    first_message: str | None = None,
    force_yolo: bool = False,
    model_override: str | None = None,
    request_id: str | None = None,
) -> Iterator[str]:
    session_id = session_path.stem
    try:
        yield from _run_chat_stream(
            session_path,
            messages,
            first_message=first_message,
            force_yolo=force_yolo,
            model_override=model_override,
            request_id=request_id,
        )
    except Exception as exc:
        telemetry.record(
            "exception",
            level="error",
            name=type(exc).__name__,
            status="exception",
            session_id=session_id,
            request_id=request_id,
            message=f"{type(exc).__name__}: {exc}",
            data={"where": "chat_stream", "traceback": traceback.format_exc()},
        )
        yield sse(
            "error",
            {
                "message": f"erreur interne de Triton ({type(exc).__name__}) : {exc}",
                "session_id": session_id,
            },
        )


def _reject(session_id: str, request_id: str | None, reason: str, message: str) -> None:
    telemetry.record(
        "chat_rejected",
        level="warning",
        name=reason,
        status="rejected",
        session_id=session_id,
        request_id=request_id,
        message=message,
    )


def _run_chat_stream(
    session_path: Path,
    messages: list[ChatCompletionMessageParam],
    *,
    first_message: str | None,
    force_yolo: bool,
    model_override: str | None,
    request_id: str | None,
) -> Iterator[str]:
    session_id = session_path.stem

    def emit(event: str, data: dict[str, object]) -> str:
        # every event tagged with its session, so a client that's switched
        # to a different conversation mid-stream can tell it apart from
        # what it's currently displaying (see App.tsx's sendMessage) - this
        # is what makes switching conversations mid-stream safe.
        return sse(event, {**data, "session_id": session_id})

    yield emit("session", {"session_id": session_id})

    if not is_api_key_configured():
        _reject(session_id, request_id, "api_key", "aucune clé API OpenRouter configurée")
        yield emit(
            "error",
            {
                "message": "Aucune clé API OpenRouter configurée. Ouvre les Paramètres "
                "(icône en bas de la barre latérale) pour en ajouter une.",
            },
        )
        return

    budget = load_monthly_budget()
    if budget is not None and current_month_cost() > budget:
        _reject(session_id, request_id, "budget", f"budget mensuel de {budget:.2f} $ dépassé")
        yield emit(
            "error",
            {
                "message": f"Budget mensuel de {budget:.2f} $ dépassé - nouveaux messages "
                "bloqués jusqu'au mois prochain. Augmente-le ou retire-le dans les Paramètres "
                "(Logs & coûts) pour continuer.",
            },
        )
        return

    project_id = load_session_project(session_id)
    project = get_project(project_id) if project_id else None
    workspace_id = (
        project.folder_path.removeprefix("workspace://")
        if state.DEPLOYMENT_PROFILE is DeploymentProfile.WEB
        and project is not None
        and project.folder_path.startswith("workspace://")
        else None
    )
    session_model = model_override or load_session_model(session_id)

    if first_message is not None:
        title_started = time.time()
        try:
            title = generate_conversation_title(first_message)
        except Exception as exc:
            telemetry.record(
                "exception",
                level="warning",
                started_at=title_started,
                name=type(exc).__name__,
                status="title_failed",
                session_id=session_id,
                request_id=request_id,
                message=f"titre non généré - {type(exc).__name__}: {exc}",
                data={"where": "conversation_title", "traceback": traceback.format_exc()},
            )
        else:
            save_title(session_path.stem, title)
            yield emit("title", {"title": title})

    for event in run_agent_loop(
        messages,
        session_id=session_id,
        project_id=project_id,
        runtime=ServerToolRuntime(project, session_id, workspace_id),
        confirmer=ServerConfirmer(),
        persist=lambda final_messages: save_session(session_path, final_messages),
        model=session_model,
        force_yolo=force_yolo,
        is_cancelled=lambda: session_id in state.CANCELLED_SESSIONS,
        on_loop_exit=lambda: state.CANCELLED_SESSIONS.discard(session_id),
        system_extras=trusted_server_instructions,
        accepts_images=model_accepts_tool_images,
        request_id=request_id,
    ):
        payload = _sse_payload(event)
        if payload is not None:
            yield emit(*payload)


# images and PDFs only: other file types are handled inconsistently across
# providers (some accept arbitrary documents, most don't), whereas these two
# map to well-defined OpenAI-compatible content parts (image_url and
# OpenRouter's file) that every model advertising the matching input
# modality accepts.
MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024
# A request with many individually-valid attachments could otherwise still
# allocate tens or hundreds of MB before reaching the provider. Keep enough
# room for two high-resolution files while bounding request memory/network.
MAX_TOTAL_ATTACHMENT_BYTES = 16 * 1024 * 1024


def validate_attachments(attachments: list[Attachment]) -> None:
    total_bytes = 0
    for a in attachments:
        is_image_or_pdf = a.data_url.startswith(("data:image/", "data:application/pdf"))
        if not is_image_or_pdf:
            raise HTTPException(400, f"attachment {a.name!r} is not a supported image or PDF")
        _, _, b64_payload = a.data_url.partition(",")
        attachment_bytes = len(b64_payload) * 3 // 4
        if attachment_bytes > MAX_ATTACHMENT_BYTES:
            raise HTTPException(
                400,
                f"attachment {a.name!r} exceeds the "
                f"{MAX_ATTACHMENT_BYTES // (1024 * 1024)}MB limit",
            )
        total_bytes += attachment_bytes
        if total_bytes > MAX_TOTAL_ATTACHMENT_BYTES:
            raise HTTPException(
                400,
                "attachments exceed the total "
                f"{MAX_TOTAL_ATTACHMENT_BYTES // (1024 * 1024)}MB request limit",
            )


def validate_image_references(attachments: list[Attachment]) -> None:
    """The Images API takes reference images, never PDFs or other files."""
    validate_attachments(attachments)
    if len(attachments) > 8:
        raise HTTPException(400, "at most 8 image references are supported")
    for attachment in attachments:
        if not attachment.data_url.startswith("data:image/"):
            raise HTTPException(400, "image generation references must be images")


def attachment_content_part(a: Attachment) -> dict[str, object]:
    if a.data_url.startswith("data:image/"):
        return {"type": "image_url", "image_url": {"url": a.data_url}}
    # OpenRouter's own extension to the OpenAI schema for document input,
    # understood natively by every model that lists "file" in
    # architecture.input_modalities (no parsing plugin needed there).
    return {"type": "file", "file": {"filename": a.name or "document.pdf", "file_data": a.data_url}}


def build_user_content(text: str, attachments: list[Attachment]) -> str | list[dict[str, object]]:
    if not attachments:
        return text
    parts: list[dict[str, object]] = []
    if text:
        parts.append({"type": "text", "text": text})
    parts.extend(attachment_content_part(a) for a in attachments)
    return parts


def truncate_before_turn(
    messages: list[ChatCompletionMessageParam], turn_index: int
) -> list[ChatCompletionMessageParam]:
    """Drops the user message that starts `turn_index` (1-based, same
    convention as turn_index_of/ensure_snapshot) and everything after it -
    used by POST /chat's edit_turn_index (edit/regenerate). Snapshots
    already taken for that turn_index are left as-is: they still describe
    the project's state right before this turn, correct regardless of how
    many times it gets redone."""
    starts = turn_start_indices(messages)
    if turn_index < 1 or turn_index > len(starts):
        raise HTTPException(400, f"invalid edit_turn_index: {turn_index}")
    return messages[: starts[turn_index - 1]]


@router.post("/chat", tags=["Chat"])
def chat(body: ChatRequest, request: Request) -> StreamingResponse:
    _require_profile_project_access(body.project_id)
    validate_attachments(body.attachments)
    if body.session_id and turns.is_running(body.session_id):
        raise HTTPException(409, "a reply is already being generated in this conversation")
    session_path, messages, is_new = resolve_session(body.session_id, body.project_id)
    if body.edit_turn_index is not None:
        messages = truncate_before_turn(messages, body.edit_turn_index)
    messages.append(
        cast(
            ChatCompletionMessageParam,
            {"role": "user", "content": build_user_content(body.message, body.attachments)},
        )
    )

    stream_kwargs: dict[str, object] = {"first_message": body.message if is_new else None}
    request_id = getattr(request.state, "request_id", None)
    if isinstance(request_id, str):
        stream_kwargs["request_id"] = request_id
    # Keep the legacy no-override call shape too: a few integrations and
    # tests intentionally replace run_chat_stream with the original small
    # signature, and no model argument is needed in the normal path.
    if body.model:
        stream_kwargs["model_override"] = body.model
        if is_new:
            save_session_model(session_path.stem, body.model)
    try:
        turn = turns.start_turn(
            session_path.stem,
            body.message,
            run_chat_stream(session_path, messages, **stream_kwargs),  # type: ignore[arg-type]
            request_id=request_id if isinstance(request_id, str) else None,
        )
    except turns.TurnBusyError as exc:
        raise HTTPException(409, "a reply is already being generated in this conversation") from exc
    return StreamingResponse(turns.follow(turn), media_type="text/event-stream")


@router.get("/chat/turns", tags=["Chat"])
def list_running_turns() -> list[dict[str, object]]:
    return [turn.summary() for turn in turns.running_turns()]


@router.get("/chat/turns/{session_id}", tags=["Chat"])
def get_turn(session_id: str) -> dict[str, object] | None:
    turn = turns.get_turn(session_id)
    return None if turn is None else turn.summary()


@router.get("/chat/turns/{session_id}/stream", tags=["Chat"])
def follow_turn(session_id: str, after: int = 0) -> StreamingResponse:
    turn = turns.get_turn(session_id)
    if turn is None:
        raise HTTPException(404, "no recent reply for this conversation")
    return StreamingResponse(turns.follow(turn, after), media_type="text/event-stream")


@router.post("/chat/confirm", tags=["Chat"])
def confirm(body: ConfirmRequest) -> dict[str, bool]:
    pending = state.PENDING_CONFIRMATIONS.get(body.confirmation_id)
    if pending is None:
        raise HTTPException(404, "unknown or already-processed confirmation")

    pending.approved = body.approved
    pending.remember = body.remember
    pending.approved_paths = set(body.approved_paths) if body.approved_paths is not None else None
    pending.event.set()
    return {"ok": True}


@router.post("/chat/cancel", tags=["Chat"])
def cancel_chat(body: CancelRequest) -> dict[str, bool]:
    """Marks a session as cancelled: run_chat_stream checks this between
    agentic-loop iterations and stops before starting another one. Doesn't
    interrupt a model call already in flight (see the client-side abort,
    which closes the connection those tokens are streamed to)."""
    state.CANCELLED_SESSIONS.add(body.session_id)
    if not turns.cancel(body.session_id):
        state.CANCELLED_SESSIONS.discard(body.session_id)
    return {"ok": True}
