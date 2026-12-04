import logging
import re
from dataclasses import dataclass
from os import getenv

import requests

from triton.mcp_client import MCPServerConfig, conversation_id_for

FORMA_SERVER_NAME = "forma"
FORMA_SESSION_ARGUMENT = "conversation_id"
VERSION_PATTERN = re.compile(
    r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$"
)
SCENE_FILE_PATTERN = re.compile(r"^(scene-\d{3,6})\.(glb|png|stl)$")
PREVIEW_FILE_PATTERN = re.compile(r"^(preview-\d{3,6})\.png$")
SCENE_CONTENT_TYPES = {"glb": "model/gltf-binary", "png": "image/png", "stl": "model/stl"}
DEFAULT_TIMEOUT = 30.0
INSTALL_TIMEOUT = 330.0
ACTIVATE_TIMEOUT = 330.0

logger = logging.getLogger("triton.forma")


@dataclass(frozen=True)
class FormaConfig:
    url: str
    token: str
    call_timeout: float = 180.0


def load_forma_config() -> FormaConfig | None:
    url = (getenv("FORMA_URL") or "").strip().rstrip("/")
    token = (getenv("FORMA_TOKEN") or "").strip()
    if not url or not token:
        return None
    raw_timeout = getenv("FORMA_CALL_TIMEOUT_SECONDS")
    try:
        call_timeout = float(raw_timeout) if raw_timeout else 180.0
    except ValueError as exc:
        raise ValueError("FORMA_CALL_TIMEOUT_SECONDS must be a number") from exc
    if call_timeout <= 0:
        raise ValueError("FORMA_CALL_TIMEOUT_SECONDS must be positive")
    return FormaConfig(url=url, token=token, call_timeout=call_timeout)


def forma_mcp_config(config: FormaConfig) -> MCPServerConfig:
    return MCPServerConfig(
        name=FORMA_SERVER_NAME,
        url=f"{config.url}/mcp",
        bearer_token=config.token,
        trusted=True,
        session_argument=FORMA_SESSION_ARGUMENT,
        call_timeout=config.call_timeout,
    )


def is_valid_version(version: str) -> bool:
    return len(version) <= 64 and VERSION_PATTERN.fullmatch(version) is not None


def forma_request(
    config: FormaConfig,
    method: str,
    path: str,
    timeout: float = DEFAULT_TIMEOUT,
    stream: bool = False,
) -> requests.Response:
    return requests.request(
        method,
        f"{config.url}{path}",
        headers={"Authorization": f"Bearer {config.token}"},
        timeout=(5.0, timeout),
        stream=stream,
    )


def active_version(config: FormaConfig) -> str | None:
    try:
        response = requests.get(f"{config.url}/health", timeout=2.0)
        data = response.json() if response.ok else None
    except (requests.RequestException, ValueError):
        return None
    version = data.get("forma") if isinstance(data, dict) else None
    return version if isinstance(version, str) else None


def delete_conversation(config: FormaConfig, session_id: str) -> None:
    conversation_id = conversation_id_for(session_id)
    try:
        response = forma_request(config, "DELETE", f"/conversations/{conversation_id}")
    except requests.RequestException as exc:
        logger.warning("could not delete Forma conversation %s: %s", conversation_id, exc)
        return
    if not response.ok:
        logger.warning(
            "could not delete Forma conversation %s: HTTP %s",
            conversation_id,
            response.status_code,
        )


def instructions_block(servers: list[tuple[str, str]]) -> str | None:
    blocks = [
        f"Instructions from the built-in MCP server '{name}' "
        f"(its tools are named mcp__{name}__*):\n{text.strip()}"
        for name, text in servers
        if text.strip()
    ]
    return "\n\n".join(blocks) if blocks else None
