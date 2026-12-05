from dataclasses import dataclass
from os import getenv

from triton.mcp_client import MCPServerConfig

TRITUNNEL_SERVER_NAME = "tritunnel"


@dataclass(frozen=True)
class TritunnelConfig:
    url: str
    token: str
    control_url: str | None = None


def load_tritunnel_config() -> TritunnelConfig | None:
    url = (getenv("TRITUNNEL_MCP_URL") or "").strip().rstrip("/")
    token = (getenv("TRITUNNEL_MCP_TOKEN") or "").strip()
    if not url or not token:
        return None
    if not url.startswith(("http://", "https://")):
        raise ValueError("TRITUNNEL_MCP_URL must start with http:// or https://")
    control_url = (getenv("TRITUNNEL_CONTROL_URL") or "").strip().rstrip("/") or None
    if control_url and not control_url.startswith(("http://", "https://")):
        raise ValueError("TRITUNNEL_CONTROL_URL must start with http:// or https://")
    return TritunnelConfig(url=url, token=token, control_url=control_url)


def tritunnel_mcp_config(config: TritunnelConfig) -> MCPServerConfig:
    return MCPServerConfig(
        name=TRITUNNEL_SERVER_NAME,
        url=config.url,
        bearer_token=config.token,
        trusted=True,
    )
