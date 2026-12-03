from typing import Literal, cast

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from triton.api.deps import _remote_workspace_for_session, _session_file_path
from triton.llm.chat_loop import is_tool_preview
from triton.remote_workspaces import (
    RemoteWorkspaceError,
    list_remote_snapshots,
    restore_remote_snapshot,
)
from triton.storage.projects import get_project
from triton.storage.sessions import load_session
from triton.storage.sessions import session_path as storage_session_path
from triton.storage.snapshots import get_snapshot, list_snapshots
from triton.tools import (
    InvalidSnapshotPathError,
    RestoreError,
    commit_diff_snapshot,
    commit_snapshot_file_content,
    diff_snapshot,
    restore_snapshot,
    snapshot_file_content,
    validate_snapshot_relative_path,
)

router = APIRouter()


MESSAGE_PREVIEW_CHARS = 80


def _user_message_preview(session_id: str, turn_index: int) -> str | None:
    """The text of the nth user message in a session (1-based) - labels a
    restore point with what it precedes ("before: ...") instead of a bare
    turn number, so picking one to restore to is actually meaningful.
    None if the session/message is gone, or that message was purely an
    attachment with no text part."""
    try:
        path = storage_session_path(session_id)
    except ValueError:
        return None
    if not path.exists():
        return None
    try:
        messages = load_session(path)
    except (OSError, ValueError):
        return None

    user_messages = [m for m in messages if m.get("role") == "user" and not is_tool_preview(m)]
    if turn_index < 1 or turn_index > len(user_messages):
        return None

    content = user_messages[turn_index - 1].get("content")
    text: str | None = content if isinstance(content, str) else None
    if text is None and isinstance(content, list):
        for part in content:
            if isinstance(part, dict) and part.get("type") == "text":
                text = cast("str | None", part.get("text"))
                break
    if not text:
        return None

    text = text.strip()
    if len(text) > MESSAGE_PREVIEW_CHARS:
        text = text[:MESSAGE_PREVIEW_CHARS].rstrip() + "..."
    return text


class SnapshotPoint(BaseModel):
    turn_index: int
    kind: str
    created_at: str
    message_preview: str | None
    # new points have an "after" state sealed at the end of the turn, so
    # they can be presented as reliable internal commits.
    has_final_state: bool


@router.get("/sessions/{session_id}/snapshots", tags=["Sessions"])
def list_session_snapshots(session_id: str) -> list[SnapshotPoint]:
    """Every restore point this session has - one per turn whose first
    write triggered a snapshot, oldest first. Empty rather than 404 when
    there are none: the desktop app uses that to decide whether to offer a
    restore action at all. For a remote (workspace://) session, only a
    restore-to-before-this-turn point exists - `kind` is "remote" and
    `has_final_state` always false (.../snapshot/diff and .../file stay
    local-only)."""
    _session_file_path(session_id)
    remote = _remote_workspace_for_session(session_id)
    if remote is not None:
        config, workspace_id = remote
        try:
            points = list_remote_snapshots(config, workspace_id, session_id)
        except RemoteWorkspaceError:
            return []
        return [
            SnapshotPoint(
                turn_index=cast(int, p["turn_index"]),
                kind="remote",
                created_at=cast(str, p["created_at"]),
                message_preview=_user_message_preview(session_id, cast(int, p["turn_index"])),
                has_final_state=False,
            )
            for p in points
        ]
    return [
        SnapshotPoint(
            turn_index=s.turn_index,
            kind=s.kind,
            created_at=s.created_at,
            message_preview=_user_message_preview(session_id, s.turn_index),
            has_final_state=s.after_location is not None,
        )
        for s in list_snapshots(session_id)
    ]


class SnapshotDiffResponse(BaseModel):
    created: list[str]
    deleted: list[str]
    modified: list[str]


@router.get("/sessions/{session_id}/snapshot/diff", tags=["Sessions"])
def get_session_snapshot_diff(
    session_id: str,
    turn_index: int,
    view: Literal["rollback", "commit"] = "rollback",
) -> SnapshotDiffResponse:
    """A preview of what restoring to this turn's snapshot would change -
    files created (restore deletes them), deleted (restore recreates them),
    or modified (restore reverts them). Fetched only when a restore
    confirmation dialog opens, not eagerly for every point on session load
    - it's real work (hashing every project file against the snapshot's
    manifest)."""
    _session_file_path(session_id)
    snapshot = get_snapshot(session_id, turn_index)
    if snapshot is None:
        raise HTTPException(404, "no snapshot for this session at that turn")

    project = get_project(snapshot.project_id)
    if project is None:
        raise HTTPException(404, "the project this snapshot belongs to no longer exists")

    try:
        diff = (
            commit_diff_snapshot(snapshot) if view == "commit" else diff_snapshot(project, snapshot)
        )
    except RestoreError as e:
        raise HTTPException(500, f"could not compute diff: {e}") from e

    return SnapshotDiffResponse(created=diff.created, deleted=diff.deleted, modified=diff.modified)


class SnapshotFileContentResponse(BaseModel):
    old: str | None
    new: str | None


@router.get("/sessions/{session_id}/snapshot/file", tags=["Sessions"])
def get_session_snapshot_file(
    session_id: str,
    turn_index: int,
    path: str,
    view: Literal["rollback", "commit"] = "rollback",
) -> SnapshotFileContentResponse:
    """Before/after text content for one file changed by this turn (see
    GET .../snapshot/diff for the list of changed paths) - powers the
    restore-history browser's per-file diff view (SnapshotHistoryView.tsx).
    `path` is relative to the project folder, exactly as it appears in the
    diff response."""
    _session_file_path(session_id)
    snapshot = get_snapshot(session_id, turn_index)
    if snapshot is None:
        raise HTTPException(404, "no snapshot for this session at that turn")

    project = get_project(snapshot.project_id)
    if project is None:
        raise HTTPException(404, "the project this snapshot belongs to no longer exists")

    try:
        path = validate_snapshot_relative_path(project, path)
        old, new = (
            commit_snapshot_file_content(snapshot, path)
            if view == "commit"
            else snapshot_file_content(project, snapshot, path)
        )
    except InvalidSnapshotPathError as e:
        raise HTTPException(400, str(e)) from e
    except RestoreError as e:
        raise HTTPException(500, f"could not read snapshot content: {e}") from e

    return SnapshotFileContentResponse(old=old, new=new)


class SnapshotRestoreRequest(BaseModel):
    turn_index: int
    # the old contract keeps restoring to the state before the turn. The
    # new timeline explicitly asks for "after" to reload the selected
    # commit.
    state: Literal["before", "after"] = "before"


@router.post("/sessions/{session_id}/snapshot/restore", tags=["Sessions"])
def restore_session_snapshot(session_id: str, body: SnapshotRestoreRequest) -> dict[str, bool]:
    """Undoes every write this session's tools made to its project folder
    from the given turn onward, back to the state captured just before that
    turn's first write - pass the oldest restore point to undo the whole
    session, or a more recent one to only undo back to a specific turn.
    Destructive - the desktop app is expected to confirm with the user
    first, like any other irreversible action. For a remote (workspace://)
    session, only "before" semantics exist - `state` is ignored."""
    _session_file_path(session_id)
    remote = _remote_workspace_for_session(session_id)
    if remote is not None:
        config, workspace_id = remote
        try:
            restore_remote_snapshot(config, workspace_id, session_id, body.turn_index)
        except RemoteWorkspaceError as exc:
            raise HTTPException(404, "no snapshot for this session at that turn") from exc
        return {"restored": True}
    snapshot = get_snapshot(session_id, body.turn_index)
    if snapshot is None:
        raise HTTPException(404, "no snapshot for this session at that turn")

    project = get_project(snapshot.project_id)
    if project is None:
        raise HTTPException(404, "the project this snapshot belongs to no longer exists")

    try:
        restore_snapshot(project, snapshot, body.state)
    except RestoreError as e:
        raise HTTPException(500, f"restore failed: {e}") from e

    return {"ok": True}
