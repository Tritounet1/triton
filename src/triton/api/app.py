import json
import logging
import secrets
import threading
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from starlette.middleware.sessions import SessionMiddleware
from starlette.staticfiles import StaticFiles

from triton import mcp_client
from triton.agents import orchestrator
from triton.api import (
    agents,
    auth,
    background_tasks,
    backup,
    chat,
    forma,
    images,
    logs,
    mcp,
    memory,
    models,
    projects,
    scheduled_tasks,
    search,
    sessions,
    settings,
    snapshots,
    state,
    telemetry,
    tritunnel,
    web,
)
from triton.api.scheduler import _scheduled_tasks_poll_loop, _scheduler_stop_event
from triton.deployment import DeploymentProfile, path_is_allowed
from triton.forma import FORMA_SERVER_NAME, forma_mcp_config
from triton.remote_workspaces import (
    RemoteWorkspaceError,
    mcp_session_workspace_id,
    purge_remote_maintenance,
)
from triton.storage.projects import load_projects
from triton.storage.sessions import list_session_ids
from triton.tools import SNAPSHOT_MAX_AGE_DAYS, purge_expired_snapshots
from triton.tritunnel import TRITUNNEL_SERVER_NAME, tritunnel_mcp_config


class _QuietPollingEndpoints(logging.Filter):
    """Drops access-log lines for endpoints the desktop app polls every
    1.5-3s (background tasks, subagents, an in-flight multi-agent run),
    which would otherwise drown out everything else. record.args[2] is the
    request path (uvicorn's h11 access log format)."""

    _quiet_prefixes = ("/background_tasks", "/subagents", "/orchestrator/")

    def filter(self, record: logging.LogRecord) -> bool:
        if not isinstance(record.args, tuple) or len(record.args) < 3:
            return True
        path = record.args[2]
        return not (isinstance(path, str) and path.startswith(self._quiet_prefixes))


logging.getLogger("uvicorn.access").addFilter(_QuietPollingEndpoints())


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    telemetry.on_startup(state.DEPLOYMENT_PROFILE.value)
    if state.DEPLOYMENT_PROFILE is DeploymentProfile.DESKTOP:
        mcp_client.manager.connect_all_enabled()
    if state.FORMA_CONFIG is not None:
        connection = mcp_client.manager.register_builtin(forma_mcp_config(state.FORMA_CONFIG))
        if not connection.connected:
            logging.getLogger("uvicorn").warning(
                "Forma MCP server not reachable yet (%s), retrying in the background",
                connection.error,
            )
    if state.TRITUNNEL_CONFIG is not None:
        connection = mcp_client.manager.register_builtin(
            tritunnel_mcp_config(state.TRITUNNEL_CONFIG)
        )
        if not connection.connected:
            logging.getLogger("uvicorn").warning(
                "Tritunnel MCP server not reachable yet (%s), retrying in the background",
                connection.error,
            )
    # orchestrator runs and scheduled tasks both work against a remote
    # workspace now too (see agents/orchestrator.py's resolve_workspace), so
    # resuming/polling shouldn't stay desktop-only - unlike
    # purge_expired_snapshots below, which only cleans the local desktop
    # snapshot store and is a genuine no-op for a web profile.
    agentic_background_work_enabled = (
        state.DEPLOYMENT_PROFILE is DeploymentProfile.DESKTOP
        or state.REMOTE_WORKSPACE_CONFIG is not None
    )
    if agentic_background_work_enabled:
        resumed = orchestrator.resume_incomplete_runs()
        if resumed:
            logging.getLogger("uvicorn").info(
                "resumed %d orchestrator run(s) interrupted by the last restart: %s",
                len(resumed),
                ", ".join(resumed),
            )
    if state.DEPLOYMENT_PROFILE is DeploymentProfile.DESKTOP:
        purged = purge_expired_snapshots()
        if purged:
            logging.getLogger("uvicorn").info(
                "purged %d snapshot(s) older than %d days", purged, SNAPSHOT_MAX_AGE_DAYS
            )
    elif state.REMOTE_WORKSPACE_CONFIG is not None:
        keep_workspace_ids = [
            p.folder_path.removeprefix("workspace://")
            for p in load_projects()
            if p.folder_path.startswith("workspace://")
        ]
        keep_workspace_ids.extend(
            mcp_session_workspace_id(session_id) for session_id in list_session_ids()
        )
        try:
            result = purge_remote_maintenance(state.REMOTE_WORKSPACE_CONFIG, keep_workspace_ids)
        except RemoteWorkspaceError:
            logging.getLogger("uvicorn").warning("workspace maintenance sweep failed at startup")
        else:
            if result["orphaned_workspaces_removed"] or result["expired_snapshots_removed"]:
                logging.getLogger("uvicorn").info(
                    "workspace maintenance: removed %d orphaned workspace(s), "
                    "%d expired snapshot(s)",
                    result["orphaned_workspaces_removed"],
                    result["expired_snapshots_removed"],
                )
    if agentic_background_work_enabled:
        scheduler_thread = threading.Thread(target=_scheduled_tasks_poll_loop, daemon=True)
        scheduler_thread.start()
    # Tauri waits for this message from the sidecar it spawned before it
    # gives the startup token to its WebView. Do not include the token in
    # the output: stdout may be copied to application logs.
    if state.LOCAL_API_TOKEN is not None:
        print("TRITON_SIDECAR_READY", flush=True)
    yield
    if agentic_background_work_enabled:
        _scheduler_stop_event.set()
    if state.FORMA_CONFIG is not None:
        mcp_client.manager.unregister_builtin(FORMA_SERVER_NAME)
    if state.TRITUNNEL_CONFIG is not None:
        mcp_client.manager.unregister_builtin(TRITUNNEL_SERVER_NAME)
    if state.DEPLOYMENT_PROFILE is DeploymentProfile.DESKTOP:
        mcp_client.manager.disconnect_all()


# route-grouping metadata for /docs and /redoc - purely cosmetic, gives a
# readable grouped view instead of one flat list of 40+ routes. Order here
# is the render order.
OPENAPI_TAGS = [
    {"name": "Chat", "description": "Send a message, confirm/deny a tool call, cancel a reply."},
    {
        "name": "Sessions",
        "description": "Conversations: history, title, pin, per-session model override, "
        "cost, export, and the write-tool safety net's snapshot/restore.",
    },
    {"name": "Search", "description": "Search conversations, files, tasks, and memory."},
    {"name": "Projects", "description": "Project folders: CRUD, file tree, raw file contents."},
    {"name": "Deployment", "description": "Enabled runtime capabilities."},
    {
        "name": "Orchestrator",
        "description": "Multi-agent runs (the /multi-agents command): dispatch a task, poll "
        "its progress.",
    },
    {"name": "Subagents", "description": "Background research sub-agents (dispatch_subagent)."},
    {
        "name": "Background Tasks",
        "description": "Long-running processes started by the model (start_background_task).",
    },
    {"name": "MCP", "description": "Configured MCP servers: list, add, toggle, remove."},
    {
        "name": "Forma",
        "description": "The built-in Forma 3D service (web profile): engine versions and the "
        "scenes saved for each conversation.",
    },
    {
        "name": "Tritunnel",
        "description": "The built-in Tritunnel service (web profile): installed version and "
        "hot updates from its published image.",
    },
    {
        "name": "Scheduled Tasks",
        "description": "Recurring prompts (hourly/daily/weekly), each resent into its own "
        "dedicated session by a poll loop that only runs while the backend is up - no "
        "catch-up for a missed occurrence, and no OS-level cron dependency.",
    },
    {
        "name": "Memory",
        "description": "The /remember global command's write path - the session/project "
        "tiers are written through the remember tool during a conversation instead, not a "
        "dedicated route.",
    },
    {"name": "Settings", "description": "Model, budget, API key, per-role model overrides."},
    {
        "name": "Backup",
        "description": "Full export of everything the harness manages under ROOT_DIR, as a "
        "single zip - for migrating to a new machine or as a safety net before a risky manual "
        "change.",
    },
    {"name": "Models", "description": "The OpenRouter model catalog."},
    {"name": "Images", "description": "Image generation and its OpenRouter model catalog."},
    {"name": "Logs", "description": "Raw event log (model/tool calls) for observability."},
    {
        "name": "Telemetry",
        "description": "Request, turn, model and tool traces behind the Journal page.",
    },
    {"name": "Health", "description": "Liveness check."},
]


async def require_local_api_token(request: Request, call_next):
    started_at = time.perf_counter()
    response: Response | None = None
    try:
        if state.DEPLOYMENT_PROFILE is DeploymentProfile.WEB:
            content_length = request.headers.get("content-length")
            try:
                request_bytes = int(content_length) if content_length is not None else 0
            except ValueError:
                response = Response(
                    content='{"detail":"invalid content-length header"}',
                    media_type="application/json",
                    status_code=400,
                )
                return response
            if request_bytes > state.WEB_RUNTIME_CONFIG.max_request_bytes:
                response = Response(
                    content='{"detail":"request body exceeds the configured limit"}',
                    media_type="application/json",
                    status_code=413,
                )
                return response
        if not path_is_allowed(
            state.DEPLOYMENT_PROFILE, request.url.path, state.REMOTE_WORKSPACE_CONFIG is not None
        ):
            response = Response(
                content='{"detail":"this endpoint is unavailable in the web deployment profile"}',
                media_type="application/json",
                status_code=403,
            )
            return response
        # let CORS answer preflight requests; the real request still needs
        # the token, or every browser request with our header would be
        # rejected before it could even be sent.
        if state.LOCAL_API_TOKEN is not None and request.method != "OPTIONS":
            supplied_token = request.headers.get(state.LOCAL_API_TOKEN_HEADER, "")
            if not secrets.compare_digest(supplied_token.encode(), state.LOCAL_API_TOKEN.encode()):
                response = Response(
                    content='{"detail":"local API authentication failed"}',
                    media_type="application/json",
                    status_code=401,
                )
                return response
        if state.DEPLOYMENT_PROFILE is DeploymentProfile.WEB:
            if state.WEB_AUTH_CONFIG is None:
                response = Response(
                    content='{"detail":"web authentication is not configured"}',
                    media_type="application/json",
                    status_code=503,
                )
                return response
            is_public = (
                request.url.path in state.WEB_AUTH_PUBLIC_PATHS
                or state.is_web_public_asset(request.url.path)
                or (request.method == "GET" and state.is_web_page_path(request.url.path))
            )
            if not is_public and not request.session.get("web_authenticated"):
                response = Response(
                    content='{"detail":"web authentication required"}',
                    media_type="application/json",
                    status_code=401,
                )
                return response
        response = await call_next(request)
        return response
    finally:
        if state.DEPLOYMENT_PROFILE is DeploymentProfile.WEB:
            logging.getLogger("uvicorn.error").info(
                json.dumps(
                    {
                        "type": "web_request",
                        "method": request.method,
                        "path": request.url.path,
                        "status_code": response.status_code if response else 500,
                        "duration_ms": round((time.perf_counter() - started_at) * 1000),
                    }
                )
            )


# The API handles local files, conversations, and configured credentials, so
# it must never grant an arbitrary website browser access to localhost.  Keep
# CORS only for Triton's own Vite development server and Tauri's documented
# production origins (the protocol differs by platform/version).
TRITON_ALLOWED_ORIGINS = [
    "http://localhost:1420",
    "http://127.0.0.1:1420",
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
]


def create_app() -> FastAPI:
    app = FastAPI(
        title="Triton API",
        description="Triton's HTTP/SSE API - everything the desktop app and CLI do goes through "
        "this, so it's usable directly (curl, scripts, another client) without either. POST /chat "
        "streams a Server-Sent Events response; every other route is plain JSON.",
        version="0.1.0",
        openapi_tags=OPENAPI_TAGS,
        lifespan=lifespan,
        # Swagger UI's own default /docs is replaced by api/web.py's (Scalar) -
        # disable it here so the two don't collide on the same path.
        docs_url=None,
    )
    app.middleware("http")(require_local_api_token)
    app.add_middleware(
        SessionMiddleware,
        secret_key=state.WEB_AUTH_CONFIG.session_secret
        if state.WEB_AUTH_CONFIG
        else secrets.token_urlsafe(32),
        https_only=(
            state.WEB_AUTH_CONFIG.secure_cookies
            if state.WEB_AUTH_CONFIG
            else state.DEPLOYMENT_PROFILE is DeploymentProfile.WEB
        ),
        same_site="lax",
        max_age=60 * 60 * 12,
    )

    app.mount("/assets", StaticFiles(directory=state.WEB_FRONTEND_DIR / "assets", check_dir=False))

    app.add_middleware(
        CORSMiddleware,
        allow_origins=TRITON_ALLOWED_ORIGINS,
        allow_methods=["*"],
        allow_headers=["*"],
        allow_credentials=True,
        expose_headers=["x-request-id"],
    )
    app.add_middleware(telemetry.TelemetryMiddleware)
    telemetry.install_log_handler()
    app.include_router(models.router)
    app.include_router(web.router)
    app.include_router(auth.router)
    app.include_router(settings.router)
    app.include_router(backup.router)
    app.include_router(chat.router)
    app.include_router(images.router)
    app.include_router(sessions.router)
    app.include_router(memory.router)
    app.include_router(search.router)
    app.include_router(snapshots.router)
    app.include_router(mcp.router)
    app.include_router(forma.router)
    app.include_router(tritunnel.router)
    app.include_router(scheduled_tasks.router)
    app.include_router(projects.router)
    app.include_router(agents.router)
    app.include_router(background_tasks.router)
    app.include_router(logs.router)
    app.include_router(telemetry.router)
    app.include_router(web.fallback_router)
    return app
