from pathlib import Path

from fastapi import HTTPException
from openai.types.chat import ChatCompletionMessageParam

from triton.api import state
from triton.deployment import project_is_allowed
from triton.llm.api import call_chat
from triton.llm.chat_loop import build_system_message
from triton.remote_workspaces import RemoteWorkspaceConfig
from triton.storage.projects import Project, get_project
from triton.storage.sessions import (
    load_session,
    load_session_project,
    new_session_path,
    save_session_project,
)
from triton.storage.sessions import session_path as storage_session_path


def _session_file_path(session_id: str) -> Path:
    """Turns a route parameter into a safe session JSON path."""
    try:
        return storage_session_path(session_id)
    except ValueError as exc:
        raise HTTPException(400, "invalid session id") from exc


def _require_profile_project_access(project_id: str | None) -> None:
    if not project_is_allowed(
        state.DEPLOYMENT_PROFILE, project_id, state.REMOTE_WORKSPACE_CONFIG is not None
    ):
        raise HTTPException(403, "projects are unavailable in the web deployment profile")
    if project_id is not None and _active_project(project_id) is None:
        raise HTTPException(404, "project not found")


def _active_project(project_id: str) -> Project | None:
    project = get_project(project_id)
    if project is None or project.origin != state.DEPLOYMENT_PROFILE.value:
        return None
    return project


def resolve_session(
    session_id: str | None,
    project_id: str | None = None,
) -> tuple[Path, list[ChatCompletionMessageParam], bool]:
    """Loads the requested session if it exists, otherwise creates a new one.
    Unlike the CLI, the API never silently resumes "the last session" - it's
    up to the client to remember its session_id. The boolean indicates
    whether it was just created (a title needs generating). `project_id`
    only applies to a newly created session, binding it to that project."""
    if session_id:
        path = _session_file_path(session_id)
        if path.exists():
            return path, load_session(path), False

    path = new_session_path()
    project = get_project(project_id) if project_id else None
    if project is not None:
        save_session_project(path.stem, project.id)
    return path, [build_system_message(path.stem, project)], True


MAX_TITLE_CHARS = 60


def generate_conversation_title(first_message: str) -> str:
    """Very short title generated from a conversation's first message, for
    client-side display only (never sent back to the model afterwards). The
    message is presented as a quote to summarize, not sent as-is in a
    "user" turn - otherwise the model tends to answer it directly instead
    of producing a title."""
    request: list[ChatCompletionMessageParam] = [
        {
            "role": "system",
            "content": "you summarize messages into a very short title (4 words maximum), in "
            "english, no quotes, no trailing period, no emoji. you never answer the question "
            "asked in the message, you only give a title that summarizes it.",
        },
        {
            "role": "user",
            "content": f"give a very short title for the conversation that starts with this "
            f'message:\n\n"{first_message}"',
        },
    ]
    result = call_chat(request)
    title = (result.content or "new conversation").strip().strip('"')
    if len(title) > MAX_TITLE_CHARS:
        title = title[: MAX_TITLE_CHARS - 1].rstrip() + "…"
    return title


def _remote_workspace_for_session(
    session_id: str | None,
) -> tuple[RemoteWorkspaceConfig, str] | None:
    config = state.REMOTE_WORKSPACE_CONFIG
    if config is None or session_id is None:
        return None
    project_id = load_session_project(session_id)
    project = get_project(project_id) if project_id else None
    if project is None or not project.folder_path.startswith("workspace://"):
        return None
    return config, project.folder_path.removeprefix("workspace://")
