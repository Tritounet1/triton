from fastapi import APIRouter, HTTPException

from triton import background_tasks
from triton.api import state
from triton.api.deps import _remote_workspace_for_session
from triton.remote_workspaces import (
    RemoteWorkspaceError,
    delete_remote_task,
    get_remote_task,
    list_remote_tasks,
    stop_remote_task,
)

router = APIRouter()


def _split_remote_task_id(task_id: str) -> tuple[str, str] | None:
    workspace_id, sep, remote_id = task_id.partition(":")
    return (workspace_id, remote_id) if sep else None


def _remote_task_summary(workspace_id: str, task: dict[str, object]) -> dict[str, object]:
    return {
        "id": f"{workspace_id}:{task['id']}",
        "session_id": task["session_id"],
        "name": task["name"],
        "command": task["command"],
        "directory": task["directory"],
        "status": task["status"],
        "exit_code": None,
        "created_at": task["created_at"],
    }


@router.get("/background_tasks", tags=["Background Tasks"])
def list_background_tasks_endpoint(session_id: str | None = None) -> list[dict[str, object]]:
    remote = _remote_workspace_for_session(session_id)
    if remote is not None:
        config, workspace_id = remote
        try:
            tasks = list_remote_tasks(config, workspace_id, session_id)
        except RemoteWorkspaceError:
            return []
        return [_remote_task_summary(workspace_id, t) for t in tasks]
    return [background_tasks.summary(t) for t in background_tasks.list_tasks(session_id)]


@router.get("/background_tasks/{task_id}", tags=["Background Tasks"])
def get_background_task(task_id: str) -> dict[str, object]:
    split = _split_remote_task_id(task_id)
    if split is not None:
        workspace_id, remote_id = split
        config = state.REMOTE_WORKSPACE_CONFIG
        if config is None:
            raise HTTPException(404, "background task not found")
        try:
            task = get_remote_task(config, workspace_id, remote_id)
        except RemoteWorkspaceError as exc:
            raise HTTPException(404, "background task not found") from exc
        return {**_remote_task_summary(workspace_id, task), "logs": task.get("logs", "")}
    task = background_tasks.get(task_id)
    if task is None:
        raise HTTPException(404, "background task not found")
    return background_tasks.detail(task)


@router.post("/background_tasks/{task_id}/stop", tags=["Background Tasks"])
def stop_background_task_endpoint(task_id: str) -> dict[str, object]:
    split = _split_remote_task_id(task_id)
    if split is not None:
        workspace_id, remote_id = split
        config = state.REMOTE_WORKSPACE_CONFIG
        if config is None:
            raise HTTPException(404, "background task not found")
        try:
            stop_remote_task(config, workspace_id, remote_id)
            task = get_remote_task(config, workspace_id, remote_id)
        except RemoteWorkspaceError as exc:
            raise HTTPException(404, "background task not found") from exc
        return {**_remote_task_summary(workspace_id, task), "logs": task.get("logs", "")}
    task = background_tasks.get(task_id)
    if task is None:
        raise HTTPException(404, "background task not found")
    background_tasks.stop(task_id)
    return background_tasks.detail(task)


@router.delete("/background_tasks/{task_id}", tags=["Background Tasks"])
def delete_background_task_endpoint(task_id: str) -> dict[str, bool]:
    split = _split_remote_task_id(task_id)
    if split is not None:
        workspace_id, remote_id = split
        config = state.REMOTE_WORKSPACE_CONFIG
        if config is None:
            raise HTTPException(404, "background task not found")
        try:
            delete_remote_task(config, workspace_id, remote_id)
        except RemoteWorkspaceError as exc:
            raise HTTPException(409, str(exc)) from exc
        return {"deleted": True}
    if background_tasks.get(task_id) is None:
        raise HTTPException(404, "background task not found")
    result = background_tasks.delete(task_id)
    if result.startswith("error:"):
        raise HTTPException(409, result)
    return {"deleted": True}
