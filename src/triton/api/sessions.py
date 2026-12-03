import json
import logging
from typing import cast

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel

from triton.api import state
from triton.api.deps import _session_file_path
from triton.api.forma import delete_session_scenes
from triton.api.projects import list_projects
from triton.deployment import DeploymentProfile
from triton.llm.chat_loop import compress_history_if_needed, is_tool_preview
from triton.remote_workspaces import (
    RemoteWorkspaceError,
    delete_remote_workspace,
    mcp_session_workspace_id,
)
from triton.storage import logs as log_store
from triton.storage import sessions as session_store
from triton.storage.sessions import (
    clear_session_model,
    delete_session,
    is_pinned,
    is_yolo_enabled,
    list_session_ids,
    load_session,
    load_session_model,
    load_session_project,
    load_title,
    save_session,
    save_session_model,
    save_title,
    set_pinned,
    set_yolo_enabled,
)
from triton.storage.sessions import session_path as storage_session_path
from triton.tools import discard_snapshot
from triton.tools.memory import remember

router = APIRouter()


class RenameRequest(BaseModel):
    title: str


@router.get("/sessions", tags=["Sessions"])
def list_sessions() -> list[dict[str, str | bool | None]]:
    if not session_store.SESSIONS_DIR.exists():
        return []
    ids = list_session_ids()
    project_ids = {project.id for project in list_projects()}
    return [
        {
            "id": session_id,
            "title": load_title(session_id),
            "project_id": load_session_project(session_id),
            "pinned": is_pinned(session_id),
        }
        for session_id in ids
        if (session_project_id := load_session_project(session_id)) is None
        or session_project_id in project_ids
    ]


class PinRequest(BaseModel):
    pinned: bool


@router.put("/sessions/{session_id}/pin", tags=["Sessions"])
def pin_session(session_id: str, body: PinRequest) -> dict[str, bool]:
    path = _session_file_path(session_id)
    if not path.exists():
        raise HTTPException(404, "session not found")
    set_pinned(session_id, body.pinned)
    return {"ok": True}


@router.get("/sessions/{session_id}/yolo", tags=["Sessions"])
def get_session_yolo(session_id: str) -> dict[str, bool]:
    """Whether the /yolo command is active for this conversation (see
    is_yolo_enabled) - the desktop app reads this on session switch/load
    to show a persistent warning, not just a one-off toast when toggled,
    since it silently changes what every following message does."""
    path = _session_file_path(session_id)
    if not path.exists():
        raise HTTPException(404, "session not found")
    return {"enabled": is_yolo_enabled(session_id)}


@router.post("/sessions/{session_id}/yolo", tags=["Sessions"])
def toggle_session_yolo(session_id: str) -> dict[str, bool]:
    """The /yolo command's backend: toggles whether this conversation skips
    the confirmation prompt for every non-read-only tool call (see
    run_chat_stream's check) - running /yolo again turns it back off.
    Doesn't touch enforce_project_sandbox at all: it only ever removes the
    confirmation step, nothing sandbox-related changes."""
    path = _session_file_path(session_id)
    if not path.exists():
        raise HTTPException(404, "session not found")
    enabled = not is_yolo_enabled(session_id)
    set_yolo_enabled(session_id, enabled)
    return {"enabled": enabled}


class ModelRequest(BaseModel):
    model: str


@router.get("/sessions/{session_id}/model", tags=["Sessions"])
def get_session_model(session_id: str) -> dict[str, str | None]:
    """The /model command's override for this conversation, if any (see
    load_session_model) - None means it's using the global default
    (GET /settings/model), like every conversation before this existed."""
    path = _session_file_path(session_id)
    if not path.exists():
        raise HTTPException(404, "session not found")
    return {"model": load_session_model(session_id)}


@router.put("/sessions/{session_id}/model", tags=["Sessions"])
def set_session_model(session_id: str, body: ModelRequest) -> dict[str, str]:
    path = _session_file_path(session_id)
    if not path.exists():
        raise HTTPException(404, "session not found")
    save_session_model(session_id, body.model)
    return {"model": body.model}


@router.delete("/sessions/{session_id}/model", tags=["Sessions"])
def delete_session_model(session_id: str) -> dict[str, None]:
    path = _session_file_path(session_id)
    if not path.exists():
        raise HTTPException(404, "session not found")
    clear_session_model(session_id)
    return {"model": None}


class SessionCost(BaseModel):
    calls: int
    prompt_tokens: int
    completion_tokens: int
    total_tokens: int
    cost_usd: float


@router.get("/sessions/{session_id}/cost", tags=["Sessions"])
def get_session_cost(session_id: str) -> SessionCost:
    """Sums every model_call log event tagged with this session_id (see
    timed_stream_chat) - the /cost command's data source. A conversation
    that only ever ran before this field existed sums to zero, not an
    error: there's nothing to attribute those older calls to."""
    _session_file_path(session_id)
    calls = prompt_tokens = completion_tokens = 0
    cost_usd = 0.0
    if log_store.LOGS_FILE.exists():
        for line in log_store.LOGS_FILE.read_text().splitlines():
            if not line.strip():
                continue
            event = json.loads(line)
            if event.get("type") != "model_call" or event.get("session_id") != session_id:
                continue
            calls += 1
            prompt_tokens += event.get("prompt_tokens") or 0
            completion_tokens += event.get("completion_tokens") or 0
            cost_usd += event.get("cost_usd") or 0
    return SessionCost(
        calls=calls,
        prompt_tokens=prompt_tokens,
        completion_tokens=completion_tokens,
        total_tokens=prompt_tokens + completion_tokens,
        cost_usd=round(cost_usd, 6),
    )


class RememberRequest(BaseModel):
    note: str


@router.post("/sessions/{session_id}/remember", tags=["Sessions"])
def remember_in_session(session_id: str, body: RememberRequest) -> dict[str, str]:
    """The /remember session command's backend - reuses the remember tool
    itself (tools/memory.py) rather than duplicating its project-vs-session
    scoping logic, so this lands in exactly the same place a model-issued
    remember call for this session would."""
    path = _session_file_path(session_id)
    if not path.exists():
        raise HTTPException(404, "session not found")
    return {"result": remember(body.note, session_id=session_id)}


@router.post("/sessions/{session_id}/compact", tags=["Sessions"])
def compact_session(session_id: str) -> dict[str, str]:
    """The /compact command's backend - forces compress_history_if_needed
    to summarize the oldest turns right now, instead of waiting for the
    automatic trigger in run_chat_stream (context already over
    MAX_CONTEXT_CHARS). Saves the compressed history back so it's what the
    next turn (and the next automatic check) build on."""
    path = _session_file_path(session_id)
    if not path.exists():
        raise HTTPException(404, "session not found")

    messages = load_session(path)
    compressed, compress_message = compress_history_if_needed(messages, force=True)
    if compress_message is None:
        return {"result": "nothing to compact yet: not enough exchanges in this conversation"}

    save_session(path, compressed)
    return {"result": compress_message}


@router.get("/sessions/search", tags=["Sessions"])
def search_sessions(q: str) -> list[str]:
    """Returns ids of sessions whose title or message content contains q
    (case-insensitive). Reads each session file directly on the server
    rather than round-tripping every full history to the client just to
    filter them - titles are already searched client-side instantly, this
    only needs to cover message content. Declared before
    /sessions/{session_id} so "search" isn't swallowed as a session id."""
    query = q.strip().lower()
    if not query:
        return []

    matches: list[str] = []
    for session_id in list_session_ids():
        try:
            messages = load_session(storage_session_path(session_id))
        except (OSError, ValueError):
            continue
        for message in messages:
            content = message.get("content")
            if isinstance(content, str) and query in content.lower():
                matches.append(session_id)
                break
    return matches


@router.get("/sessions/{session_id}", tags=["Sessions"])
def get_session(session_id: str) -> list[dict[str, object]]:
    """Returns the raw message dicts as stored on disk. Typed loosely
    (not list[ChatCompletionMessageParam]) on purpose: that TypedDict-based
    return type made FastAPI's response serialization silently strip extra
    keys we stash on assistant messages (e.g. "model", used by the desktop
    app to show which model answered)."""
    path = _session_file_path(session_id)
    if not path.exists():
        raise HTTPException(404, "session not found")
    messages = cast(list[dict[str, object]], load_session(path))
    return [message for message in messages if not is_tool_preview(message)]


def _message_text_and_attachments(content: object) -> tuple[str, list[str]]:
    """Plain text plus a short description per attachment, for a stored
    message's content - either a plain string, or a list of parts
    (text/image_url/file) once build_user_content added an attachment."""
    if isinstance(content, str):
        return content, []
    if not isinstance(content, list):
        return "", []
    text_parts: list[str] = []
    attachments: list[str] = []
    for part in content:
        if not isinstance(part, dict):
            continue
        part_type = part.get("type")
        if part_type == "text":
            text_parts.append(str(part.get("text", "")))
        elif part_type == "image_url":
            attachments.append("image jointe")
        elif part_type == "file":
            file_info = part.get("file")
            filename = (
                file_info.get("filename", "document") if isinstance(file_info, dict) else None
            )
            attachments.append(f"fichier joint : {filename or 'document'}")
    return "\n".join(text_parts), attachments


def export_session_as_markdown(messages: list[dict[str, object]], title: str) -> str:
    """Readable transcript for sharing/archiving outside sessions/ (not
    versioned, lives only on this machine) - one "---" per user turn, tool
    calls rendered as blockquotes under the assistant reply that made them."""
    tool_results: dict[str, str] = {}
    for m in messages:
        if m.get("role") != "tool":
            continue
        call_id, result = m.get("tool_call_id"), m.get("content")
        if isinstance(call_id, str) and isinstance(result, str):
            tool_results[call_id] = result

    lines = [f"# {title}", ""]
    first_turn = True
    for m in messages:
        role = m.get("role")
        if role in ("system", "tool") or is_tool_preview(m):
            continue

        if role == "user":
            if not first_turn:
                lines.extend(["---", ""])
            first_turn = False
            text, attachments = _message_text_and_attachments(m.get("content"))
            lines.extend(["**Vous**", ""])
            if text:
                lines.extend([text, ""])
            lines.extend(f"*[{a}]*" for a in attachments)
            if attachments:
                lines.append("")

        elif role == "assistant":
            model = m.get("model")
            header = f"**Triton** ({model})" if isinstance(model, str) and model else "**Triton**"
            lines.append(header)
            lines.append("")
            content = m.get("content")
            if isinstance(content, str) and content:
                lines.extend([content, ""])
            for tool_call in cast(list[object], m.get("tool_calls") or []):
                if not isinstance(tool_call, dict):
                    continue
                function = tool_call.get("function")
                if not isinstance(function, dict):
                    continue
                name = function.get("name", "?")
                args = function.get("arguments", "")
                result = tool_results.get(cast(str, tool_call.get("id", "")), "")
                lines.append(f"> 🔧 `{name}({args})`")
                if result:
                    preview = result if len(result) < 1000 else result[:1000] + "…"
                    lines.extend(f"> {line}" for line in preview.splitlines())
                lines.append("")

    return "\n".join(lines).rstrip() + "\n"


@router.get("/sessions/{session_id}/export", tags=["Sessions"])
def export_session(session_id: str, export_format: str = "markdown") -> Response:
    path = _session_file_path(session_id)
    if not path.exists():
        raise HTTPException(404, "session not found")
    messages = cast(list[dict[str, object]], load_session(path))
    title = load_title(session_id) or session_id

    if export_format == "json":
        content = json.dumps(messages, ensure_ascii=False, indent=2)
        media_type, filename = "application/json", f"{session_id}.json"
    else:
        content = export_session_as_markdown(messages, title)
        media_type, filename = "text/markdown", f"{session_id}.md"

    return Response(
        content=content,
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.put("/sessions/{session_id}/title", tags=["Sessions"])
def rename_session(session_id: str, body: RenameRequest) -> dict[str, bool]:
    path = _session_file_path(session_id)
    if not path.exists():
        raise HTTPException(404, "session not found")
    save_title(session_id, body.title)
    return {"ok": True}


@router.delete("/sessions/{session_id}", tags=["Sessions"])
def remove_session(session_id: str) -> dict[str, bool]:
    _session_file_path(session_id)
    if not delete_session(session_id):
        raise HTTPException(404, "session not found")
    discard_snapshot(session_id)
    delete_session_scenes(session_id)
    if (
        state.DEPLOYMENT_PROFILE is DeploymentProfile.WEB
        and state.REMOTE_WORKSPACE_CONFIG is not None
    ):
        try:
            delete_remote_workspace(
                state.REMOTE_WORKSPACE_CONFIG, mcp_session_workspace_id(session_id)
            )
        except RemoteWorkspaceError:
            logging.getLogger("uvicorn").warning(
                "could not delete MCP workspace for session %s", session_id
            )
    return {"ok": True}
