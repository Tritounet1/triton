import pytest

from triton import mcp_client
from triton.api import state
from triton.api.tool_runtime import _active_tool_schemas
from triton.deployment import DeploymentProfile
from triton.tools import TOOLS_REGISTRY, Tool
from triton.tritunnel import TritunnelConfig, load_tritunnel_config, tritunnel_mcp_config


def test_config_needs_both_variables(monkeypatch):
    monkeypatch.setenv("TRITUNNEL_MCP_URL", "http://workspace:7070/mcp/")
    monkeypatch.delenv("TRITUNNEL_MCP_TOKEN", raising=False)
    assert load_tritunnel_config() is None
    monkeypatch.setenv("TRITUNNEL_MCP_TOKEN", "t")
    assert load_tritunnel_config() == TritunnelConfig(url="http://workspace:7070/mcp", token="t")


def test_config_rejects_a_url_without_scheme(monkeypatch):
    monkeypatch.setenv("TRITUNNEL_MCP_URL", "workspace:7070/mcp")
    monkeypatch.setenv("TRITUNNEL_MCP_TOKEN", "t")
    with pytest.raises(ValueError):
        load_tritunnel_config()


def test_mcp_config_is_a_trusted_http_server_with_bearer():
    config = tritunnel_mcp_config(TritunnelConfig(url="http://workspace:7070/mcp", token="t"))
    assert config.name == "tritunnel"
    assert config.transport == "http"
    assert config.bearer_token == "t"
    assert config.trusted
    assert config.session_argument is None
    assert mcp_client._http_headers(config) == {"Authorization": "Bearer t"}


def test_tritunnel_tools_are_offered_in_the_web_profile(monkeypatch):
    monkeypatch.setattr(state, "DEPLOYMENT_PROFILE", DeploymentProfile.WEB)
    monkeypatch.setattr(state, "REMOTE_WORKSPACE_CONFIG", None)
    name = "mcp__tritunnel__expose_port"
    tool = Tool(
        schema={
            "type": "function",
            "function": {"name": name, "parameters": {"type": "object", "properties": {}}},
        },
        fn=lambda: "",
        read_only=False,
        trusted=True,
    )
    monkeypatch.setitem(TOOLS_REGISTRY, name, tool)
    names = [schema["function"]["name"] for schema in _active_tool_schemas()]
    assert name in names
