from typing import cast

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from triton import mcp_client
from triton.api import state
from triton.deployment import DeploymentProfile
from triton.remote_workspaces import (
    RemoteWorkspaceError,
    add_remote_mcp_server,
    delete_remote_mcp_server,
    list_remote_mcp_servers,
    toggle_remote_mcp_server,
    update_remote_mcp_server,
)

router = APIRouter()


class MCPServerCreate(BaseModel):
    name: str
    command: str
    args: list[str] = []
    env: dict[str, str] = {}
    enabled: bool = True


class MCPServerToggle(BaseModel):
    enabled: bool


@router.get("/mcp/servers", tags=["MCP"])
def list_mcp_servers() -> list[mcp_client.ServerStatus]:
    if (
        state.DEPLOYMENT_PROFILE is DeploymentProfile.WEB
        and state.REMOTE_WORKSPACE_CONFIG is not None
    ):
        try:
            statuses = list_remote_mcp_servers(state.REMOTE_WORKSPACE_CONFIG)
            return cast(list[mcp_client.ServerStatus], statuses)
        except RemoteWorkspaceError as exc:
            raise HTTPException(503, str(exc)) from exc
    return mcp_client.manager.status()


@router.post("/mcp/servers", tags=["MCP"])
def add_mcp_server(body: MCPServerCreate) -> list[mcp_client.ServerStatus]:
    if (
        state.DEPLOYMENT_PROFILE is DeploymentProfile.WEB
        and state.REMOTE_WORKSPACE_CONFIG is not None
    ):
        try:
            return cast(
                list[mcp_client.ServerStatus],
                add_remote_mcp_server(state.REMOTE_WORKSPACE_CONFIG, body.model_dump()),
            )
        except RemoteWorkspaceError as exc:
            raise HTTPException(503, str(exc)) from exc
    config = mcp_client.MCPServerConfig(
        name=body.name, command=body.command, args=body.args, env=body.env, enabled=body.enabled
    )
    try:
        mcp_client.manager.add_server(config)
    except ValueError as e:
        raise HTTPException(409, str(e)) from e
    return mcp_client.manager.status()


@router.put("/mcp/servers/{name}", tags=["MCP"])
def toggle_mcp_server(name: str, body: MCPServerToggle) -> list[mcp_client.ServerStatus]:
    if (
        state.DEPLOYMENT_PROFILE is DeploymentProfile.WEB
        and state.REMOTE_WORKSPACE_CONFIG is not None
    ):
        try:
            return cast(
                list[mcp_client.ServerStatus],
                toggle_remote_mcp_server(state.REMOTE_WORKSPACE_CONFIG, name, body.enabled),
            )
        except RemoteWorkspaceError as exc:
            raise HTTPException(503, str(exc)) from exc
    try:
        mcp_client.manager.set_enabled(name, body.enabled)
    except KeyError as e:
        raise HTTPException(404, "MCP server not found") from e
    return mcp_client.manager.status()


@router.patch("/mcp/servers/{name}", tags=["MCP"])
def update_mcp_server(name: str, body: MCPServerCreate) -> list[mcp_client.ServerStatus]:
    if (
        state.DEPLOYMENT_PROFILE is DeploymentProfile.WEB
        and state.REMOTE_WORKSPACE_CONFIG is not None
    ):
        try:
            return cast(
                list[mcp_client.ServerStatus],
                update_remote_mcp_server(state.REMOTE_WORKSPACE_CONFIG, name, body.model_dump()),
            )
        except RemoteWorkspaceError as exc:
            raise HTTPException(503, str(exc)) from exc
    config = mcp_client.MCPServerConfig(
        name=body.name, command=body.command, args=body.args, env=body.env, enabled=body.enabled
    )
    try:
        mcp_client.manager.update_server(name, config)
    except KeyError as e:
        raise HTTPException(404, "MCP server not found") from e
    except ValueError as e:
        raise HTTPException(409, str(e)) from e
    return mcp_client.manager.status()


@router.delete("/mcp/servers/{name}", tags=["MCP"])
def remove_mcp_server(name: str) -> list[mcp_client.ServerStatus]:
    if (
        state.DEPLOYMENT_PROFILE is DeploymentProfile.WEB
        and state.REMOTE_WORKSPACE_CONFIG is not None
    ):
        try:
            return cast(
                list[mcp_client.ServerStatus],
                delete_remote_mcp_server(state.REMOTE_WORKSPACE_CONFIG, name),
            )
        except RemoteWorkspaceError as exc:
            raise HTTPException(503, str(exc)) from exc
    mcp_client.manager.remove_server(name)
    return mcp_client.manager.status()
