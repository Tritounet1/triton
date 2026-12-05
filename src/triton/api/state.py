import threading
from dataclasses import dataclass, field
from pathlib import Path

from triton.deployment import DeploymentProfile, load_deployment_profile, load_web_auth_config
from triton.forma import load_forma_config
from triton.login_rate_limit import load_login_rate_limiter
from triton.remote_workspaces import load_remote_workspace_config
from triton.tritunnel import load_tritunnel_config
from triton.web_runtime import load_web_runtime_config

# A packaged Tauri app gives its bundled sidecar a fresh token over stdin at
# launch, protecting the loopback API from another local process binding
# port 8000 first. Optional for the CLI/Vite dev workflow, which starts
# server.py separately.
LOCAL_API_TOKEN: str | None = None
LOCAL_API_TOKEN_HEADER = "X-Triton-Local-Token"
DEPLOYMENT_PROFILE = load_deployment_profile()
WEB_AUTH_CONFIG = load_web_auth_config()
WEB_RUNTIME_CONFIG = load_web_runtime_config()
WEB_LOGIN_RATE_LIMITER = load_login_rate_limiter()
REMOTE_WORKSPACE_CONFIG = load_remote_workspace_config()
FORMA_CONFIG = load_forma_config() if DEPLOYMENT_PROFILE is DeploymentProfile.WEB else None
TRITUNNEL_CONFIG = load_tritunnel_config() if DEPLOYMENT_PROFILE is DeploymentProfile.WEB else None
WEB_AUTH_PUBLIC_PATHS = {"/", "/auth/login", "/auth/session", "/health"}
WEB_FRONTEND_DIR = Path(__file__).resolve().parents[3] / "app-desktop" / "dist"
WEB_PAGE_PATHS = ("/c", "/recherche", "/taches", "/journal")
WEB_PUBLIC_ASSET_PATHS = {"/manifest.webmanifest", "/default-logo.png"}
WEB_PUBLIC_ASSET_PREFIXES = ("/assets/", "/icons/")


def is_web_public_asset(path: str) -> bool:
    return path in WEB_PUBLIC_ASSET_PATHS or path.startswith(WEB_PUBLIC_ASSET_PREFIXES)


def is_web_page_path(path: str) -> bool:
    return any(path == page or path.startswith(f"{page}/") for page in WEB_PAGE_PATHS)


@dataclass
class PendingConfirmation:
    event: threading.Event = field(default_factory=threading.Event)
    approved: bool = False
    remember: bool = False
    approved_paths: set[str] | None = None


PENDING_CONFIRMATIONS: dict[str, PendingConfirmation] = {}

# session ids for which the client asked to stop the agentic loop; checked
# between iterations in run_agent_loop (see chat/cancel in api/chat.py)
CANCELLED_SESSIONS: set[str] = set()
