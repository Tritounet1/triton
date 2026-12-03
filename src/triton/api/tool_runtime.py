from typing import cast

from openai.types.chat import ChatCompletionToolParam

from triton import mcp_client
from triton.api import state
from triton.api.models import model_supports_images
from triton.deployment import DeploymentProfile, tool_is_allowed
from triton.forma import instructions_block
from triton.llm.agent_loop import ToolArgumentError
from triton.remote_workspaces import (
    RemoteWorkspaceError,
    ensure_remote_mcp_session_workspace,
    ensure_remote_snapshot,
    invoke_remote_mcp_tool,
    invoke_remote_workspace_tool,
    list_remote_mcp_tools,
    list_remote_tasks,
    normalize_remote_workspace_args,
    start_remote_task,
    stop_remote_task,
)
from triton.storage.projects import Project
from triton.storage.settings import load_tool_previews_enabled
from triton.tool_executor import ToolExecutor
from triton.tools import TOOLS_REGISTRY, Tool, ensure_snapshot, finalize_snapshot, invoke_tool


def _remote_mcp_tools() -> dict[str, Tool]:
    if state.REMOTE_WORKSPACE_CONFIG is None:
        return {}
    try:
        schemas = list_remote_mcp_tools(state.REMOTE_WORKSPACE_CONFIG)
    except RemoteWorkspaceError:
        return {}
    tools: dict[str, Tool] = {}
    for schema in schemas:
        function = schema.get("function")
        name = function.get("name") if isinstance(function, dict) else None
        if not isinstance(name, str) or not name.startswith(mcp_client.MCP_PREFIX):
            continue
        tools[name] = Tool(
            schema=cast(ChatCompletionToolParam, schema), fn=lambda: "", read_only=False
        )
    return tools


def _trusted_local_tool(name: str) -> Tool | None:
    tool = TOOLS_REGISTRY.get(name)
    return tool if tool is not None and tool.trusted else None


def _active_tool_schemas(workspace_id: str | None = None) -> list[ChatCompletionToolParam]:
    schemas = [
        tool.schema
        for name, tool in TOOLS_REGISTRY.items()
        if tool.trusted
        or (
            tool_is_allowed(
                state.DEPLOYMENT_PROFILE, name, state.REMOTE_WORKSPACE_CONFIG is not None
            )
            and not (
                state.DEPLOYMENT_PROFILE is DeploymentProfile.WEB
                and name.startswith(mcp_client.MCP_PREFIX)
            )
        )
    ]
    local_names = {name for name, tool in TOOLS_REGISTRY.items() if tool.trusted}
    return [
        *schemas,
        *(tool.schema for name, tool in _remote_mcp_tools().items() if name not in local_names),
    ]


def _invoke_chat_tool(
    tool: Tool, name: str, args: dict[str, object], session_id: str, workspace_id: str | None
) -> str:
    return ToolExecutor(
        state.REMOTE_WORKSPACE_CONFIG,
        invoke_tool,
        invoke_remote_workspace_tool,
        invoke_remote_mcp_tool,
        start_remote_task,
        stop_remote_task,
        list_remote_tasks,
    ).invoke(tool, name, args, session_id, workspace_id)


def _mcp_execution_workspace(session_id: str, workspace_id: str | None) -> str | None:
    if workspace_id is not None:
        return workspace_id
    if (
        state.DEPLOYMENT_PROFILE is not DeploymentProfile.WEB
        or state.REMOTE_WORKSPACE_CONFIG is None
    ):
        return None
    return ensure_remote_mcp_session_workspace(state.REMOTE_WORKSPACE_CONFIG, session_id)


def _ensure_write_snapshot(
    project: Project | None, session_id: str, turn_index: int, workspace_id: str | None
) -> bool:
    if workspace_id is None:
        return ensure_snapshot(project, session_id, turn_index)
    config = state.REMOTE_WORKSPACE_CONFIG
    if config is None:
        return False
    try:
        return ensure_remote_snapshot(config, workspace_id, session_id, turn_index)
    except RemoteWorkspaceError:
        return False


class ServerToolRuntime:
    def __init__(self, project: Project | None, session_id: str, workspace_id: str | None) -> None:
        self._project = project
        self._session_id = session_id
        self._workspace_id = workspace_id

    @property
    def project(self) -> Project | None:
        return self._project

    @property
    def remote_workspace(self) -> bool:
        return self._workspace_id is not None

    def schemas(self) -> list[ChatCompletionToolParam]:
        return _active_tool_schemas(self._workspace_id)

    def resolve(self, name: str) -> Tool | None:
        trusted_tool = _trusted_local_tool(name)
        if trusted_tool is not None:
            return trusted_tool
        remote_mcp_tool = _remote_mcp_tools().get(name)
        return (
            remote_mcp_tool
            if state.DEPLOYMENT_PROFILE is DeploymentProfile.WEB
            and name.startswith(mcp_client.MCP_PREFIX)
            else TOOLS_REGISTRY.get(name)
        )

    def prepare_args(self, name: str, args: dict[str, object]) -> dict[str, object]:
        if self._workspace_id is None or _trusted_local_tool(name) is not None:
            return args
        try:
            return normalize_remote_workspace_args(self._workspace_id, name, args)
        except RemoteWorkspaceError as exc:
            raise ToolArgumentError(str(exc)) from exc

    def unavailable_reason(self, name: str) -> str | None:
        if _trusted_local_tool(name) is not None:
            return None
        remote_tool_enabled = self._workspace_id is not None or (
            state.DEPLOYMENT_PROFILE is DeploymentProfile.WEB
            and state.REMOTE_WORKSPACE_CONFIG is not None
            and name.startswith(mcp_client.MCP_PREFIX)
        )
        if tool_is_allowed(state.DEPLOYMENT_PROFILE, name, remote_tool_enabled):
            return None
        return f"error: {name} is unavailable in the web deployment profile"

    def invoke(self, tool: Tool, name: str, args: dict[str, object]) -> str:
        if tool.trusted:
            return _invoke_chat_tool(tool, name, args, self._session_id, None)
        execution_workspace_id = (
            _mcp_execution_workspace(self._session_id, self._workspace_id)
            if name.startswith(mcp_client.MCP_PREFIX)
            else self._workspace_id
        )
        return _invoke_chat_tool(tool, name, args, self._session_id, execution_workspace_id)

    def ensure_snapshot(self, turn_index: int) -> bool:
        return _ensure_write_snapshot(
            self._project, self._session_id, turn_index, self._workspace_id
        )

    def finalize_snapshot(self, turn_index: int) -> bool:
        return finalize_snapshot(self._project, self._session_id, turn_index)


def trusted_server_instructions() -> str | None:
    return instructions_block(mcp_client.manager.trusted_instructions())


def model_accepts_tool_images(model: str) -> bool:
    return load_tool_previews_enabled() and model_supports_images(model)
