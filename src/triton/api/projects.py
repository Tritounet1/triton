import contextlib
import uuid
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel

from triton.api import state
from triton.api.deps import _active_project
from triton.deployment import DeploymentProfile
from triton.paths import ROOT_DIR
from triton.remote_workspaces import (
    RemoteWorkspaceError,
    create_remote_workspace,
    delete_remote_workspace,
    initialize_remote_workspace,
    remote_workspace_file,
    remote_workspace_tree,
)
from triton.storage.logs import log_event
from triton.storage.projects import (
    Project,
    create_project,
    delete_project,
    load_projects,
    rename_project,
)
from triton.storage.sessions import clear_session_project, list_session_ids, load_session_project
from triton.tools import discard_snapshots_for_project, is_skipped

router = APIRouter()


class ProjectCreate(BaseModel):
    name: str
    folder_path: str = ""
    git_url: str | None = None
    template: str | None = None


class ProjectRename(BaseModel):
    name: str


@router.get("/projects", tags=["Projects"])
def list_projects() -> list[Project]:
    return [
        project for project in load_projects() if project.origin == state.DEPLOYMENT_PROFILE.value
    ]


@router.get("/deployment/capabilities", tags=["Deployment"])
def deployment_capabilities() -> dict[str, bool]:
    remote_workspaces = state.REMOTE_WORKSPACE_CONFIG is not None
    return {
        "remote_workspaces": remote_workspaces,
        "projects": state.DEPLOYMENT_PROFILE is DeploymentProfile.DESKTOP or remote_workspaces,
        "background_tasks": state.DEPLOYMENT_PROFILE is DeploymentProfile.DESKTOP
        or remote_workspaces,
        "subagents": state.DEPLOYMENT_PROFILE is DeploymentProfile.DESKTOP or remote_workspaces,
        "snapshots": state.DEPLOYMENT_PROFILE is DeploymentProfile.DESKTOP or remote_workspaces,
        "orchestrator": state.DEPLOYMENT_PROFILE is DeploymentProfile.DESKTOP or remote_workspaces,
    }


@router.post("/projects", tags=["Projects"])
def add_project(body: ProjectCreate) -> list[Project]:
    if state.DEPLOYMENT_PROFILE is DeploymentProfile.WEB:
        config = state.REMOTE_WORKSPACE_CONFIG
        if config is None:
            raise HTTPException(503, "remote workspaces are not configured")
        project_id = uuid.uuid4().hex
        try:
            create_remote_workspace(config, project_id)
            if body.git_url or body.template:
                initialize_remote_workspace(
                    config, project_id, git_url=body.git_url, template=body.template
                )
        except RemoteWorkspaceError as exc:
            with contextlib.suppress(RemoteWorkspaceError):
                delete_remote_workspace(config, project_id)
            raise HTTPException(503, str(exc)) from exc
        create_project(body.name, f"workspace://{project_id}", project_id, origin="web")
        log_event(type="project_created", project_id=project_id, remote=True)
        return list_projects()
    folder = Path(body.folder_path)
    if not folder.is_dir():
        raise HTTPException(400, "folder not found")
    project = create_project(body.name, str(folder), origin="desktop")
    log_event(type="project_created", project_id=project.id, remote=False)
    return list_projects()


@router.put("/projects/{project_id}", tags=["Projects"])
def rename_project_endpoint(project_id: str, body: ProjectRename) -> list[Project]:
    if _active_project(project_id) is None or not rename_project(project_id, body.name):
        raise HTTPException(404, "project not found")
    return list_projects()


@router.delete("/projects/{project_id}", tags=["Projects"])
def remove_project(project_id: str) -> list[Project]:
    project = _active_project(project_id)
    if project is None:
        raise HTTPException(404, "project not found")
    if state.DEPLOYMENT_PROFILE is DeploymentProfile.WEB:
        config = state.REMOTE_WORKSPACE_CONFIG
        if config is None or not project.folder_path.startswith("workspace://"):
            raise HTTPException(404, "remote workspace not found")
        try:
            delete_remote_workspace(config, project.folder_path.removeprefix("workspace://"))
        except RemoteWorkspaceError as exc:
            raise HTTPException(503, str(exc)) from exc
    else:
        discard_snapshots_for_project(project_id)
    log_event(
        type="project_deleted",
        project_id=project_id,
        remote=project.folder_path.startswith("workspace://"),
    )
    delete_project(project_id)
    for session_id in list_session_ids():
        if load_session_project(session_id) == project_id:
            clear_session_project(session_id)
    return list_projects()


MAX_TREE_ENTRIES = 2000


def _build_tree(directory: Path, budget: list[int]) -> list[dict[str, object]]:
    """Recursively lists a directory's contents (skipping noisy directories
    like .git/node_modules/.venv, see tools.is_skipped), decrementing the
    shared `budget` counter so the whole walk stops once MAX_TREE_ENTRIES is
    reached rather than per-directory."""
    entries: list[dict[str, object]] = []
    try:
        children = sorted(directory.iterdir(), key=lambda p: (p.is_file(), p.name.lower()))
    except OSError:
        return entries

    for child in children:
        if budget[0] <= 0:
            break
        if is_skipped(child):
            continue
        # never follow links while walking the project tree. `Path.is_dir()`
        # follows them, so a link to an external directory used to reveal
        # its names despite the project boundary. Hiding every symlink is
        # intentional: an internal one can form a cycle too, and the file
        # endpoint already validates the resolved target on request.
        if child.is_symlink():
            continue
        budget[0] -= 1
        if child.is_dir():
            entries.append(
                {
                    "name": child.name,
                    "path": str(child),
                    "is_dir": True,
                    "children": _build_tree(child, budget),
                }
            )
        else:
            entries.append({"name": child.name, "path": str(child), "is_dir": False})

    return entries


@router.get("/projects/{project_id}/tree", tags=["Projects"])
def get_project_tree(project_id: str) -> dict[str, object]:
    project = _active_project(project_id)
    if project is None:
        raise HTTPException(404, "project not found")

    if state.DEPLOYMENT_PROFILE is DeploymentProfile.WEB:
        config = state.REMOTE_WORKSPACE_CONFIG
        if config is None or not project.folder_path.startswith("workspace://"):
            raise HTTPException(404, "remote workspace not found")
        try:
            return remote_workspace_tree(config, project.folder_path.removeprefix("workspace://"))
        except RemoteWorkspaceError as exc:
            raise HTTPException(503, str(exc)) from exc

    root = Path(project.folder_path)
    if not root.is_dir():
        raise HTTPException(404, "project folder no longer exists")

    budget = [MAX_TREE_ENTRIES]
    tree = _build_tree(root, budget)
    return {"tree": tree, "truncated": budget[0] <= 0}


@router.get("/projects/{project_id}/file", tags=["Projects"])
def get_project_file(project_id: str, path: str) -> Response:
    """Serves one file's raw bytes for the desktop app's in-app viewer
    (PDF/HTML/Markdown preview - see ProjectFilePanel.tsx/FileViewerPanel.tsx),
    as an alternative to opening it with the OS's default app. `path` must
    resolve inside the project's folder - the same containment check
    enforce_project_sandbox uses for tool calls, applied here by hand since
    this endpoint takes a single free-form path, not a tool call's args."""
    project = _active_project(project_id)
    if project is None:
        raise HTTPException(404, "project not found")

    if state.DEPLOYMENT_PROFILE is DeploymentProfile.WEB:
        config = state.REMOTE_WORKSPACE_CONFIG
        if config is None or not project.folder_path.startswith("workspace://"):
            raise HTTPException(404, "remote workspace not found")
        try:
            content, media_type = remote_workspace_file(
                config, project.folder_path.removeprefix("workspace://"), path
            )
        except RemoteWorkspaceError as exc:
            raise HTTPException(503, str(exc)) from exc
        return Response(content=content, media_type=media_type)

    root = Path(project.folder_path).resolve()
    target = Path(path).resolve()
    if target.is_relative_to(ROOT_DIR):
        raise HTTPException(403, "path resolves inside the harness's own installation directory")
    if not target.is_relative_to(root):
        raise HTTPException(403, "path resolves outside the project folder")
    if not target.is_file():
        raise HTTPException(404, "file not found")

    return FileResponse(target)
