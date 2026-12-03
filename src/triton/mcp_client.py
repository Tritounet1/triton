"""MCP (Model Context Protocol) integration: connects the harness to
external tool servers instead of hand-coding each tool as in tools.py. A
configured MCP server (same format as Claude Desktop: command/args/env)
shows up as extra tools in tools.TOOLS_REGISTRY, available to the agentic
loop (llm/agent_loop.py) used by main.py and server.py without any change on their side.

The MCP SDK is async; the rest of the harness (Tool.fn) is synchronous.
Rather than rewriting the whole agentic loop as async, a dedicated asyncio
loop runs in a background thread and hosts all open MCP sessions; each
synchronous Tool.fn submits its coroutine to that loop via
asyncio.run_coroutine_threadsafe() and waits for the result.
"""

import asyncio
import contextlib
import copy
import json
import logging
import os
import re
import threading
from collections.abc import AsyncIterator, Callable, Coroutine
from dataclasses import dataclass, field
from typing import Any, NotRequired, TypedDict, cast

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import get_default_environment, stdio_client
from mcp.client.streamable_http import streamable_http_client
from mcp.shared._httpx_utils import create_mcp_http_client
from mcp.types import (
    AudioContent,
    CallToolResult,
    EmbeddedResource,
    ImageContent,
    ResourceLink,
    TextContent,
    TextResourceContents,
)
from mcp.types import Tool as MCPTool

from triton.paths import ROOT_DIR
from triton.storage.keychain import get_secret, set_secret
from triton.tools import TOOLS_REGISTRY, Tool, ToolResult, rebuild_tools_list
from triton.tools._shared import MCP_TOOL_PREFIX

CONFIG_PATH = ROOT_DIR / "mcp_servers.json"
MCP_PREFIX = MCP_TOOL_PREFIX
CALL_TIMEOUT = 60
CONNECT_TIMEOUT = 20
RECONNECT_INITIAL_DELAY = 2.0
RECONNECT_MAX_DELAY = 60.0
CONVERSATION_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$")

logger = logging.getLogger("triton.mcp")


class ServerStatus(TypedDict):
    name: str
    command: str
    args: list[str]
    enabled: bool
    connected: bool
    error: str | None
    tools: list[str]
    transport: NotRequired[str]
    url: NotRequired[str]
    builtin: NotRequired[bool]


@dataclass
class MCPServerConfig:
    name: str
    command: str = ""
    args: list[str] = field(default_factory=list)
    env: dict[str, str] = field(default_factory=dict)
    enabled: bool = True
    url: str = ""
    headers: dict[str, str] = field(default_factory=dict)
    bearer_token: str = ""
    trusted: bool = False
    session_argument: str | None = None
    call_timeout: float = CALL_TIMEOUT

    @property
    def transport(self) -> str:
        return "http" if self.url else "stdio"


class BuiltinServerError(PermissionError):
    pass


def conversation_id_for(session_id: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_-]", "_", session_id)
    if not cleaned or not cleaned[0].isalnum():
        cleaned = f"s{cleaned}"
    return cleaned[:128]


def _env_secret_name(server_name: str, variable: str) -> str:
    return f"mcp:{server_name}:{variable}"


def _header_secret_name(server_name: str, header: str) -> str:
    return f"mcp:{server_name}:header:{header}"


def _bearer_secret_name(server_name: str) -> str:
    return f"mcp:{server_name}:bearer_token"


def _http_headers(config: MCPServerConfig) -> dict[str, str]:
    headers = dict(config.headers)
    if config.bearer_token:
        headers["Authorization"] = f"Bearer {config.bearer_token}"
    return headers


def _normalize_arg(argument: str) -> str:
    value = argument[1:-1] if argument.startswith("<") and argument.endswith(">") else argument
    return value if value.startswith(("https://", "http://")) else argument


def load_configs() -> list[MCPServerConfig]:
    if not CONFIG_PATH.exists():
        return []
    raw = json.loads(CONFIG_PATH.read_text())
    configs: list[MCPServerConfig] = []
    migrated = False
    for item in raw:
        if not isinstance(item, dict):
            continue
        name = item.get("name")
        persisted_env = item.get("env", {})
        env_keys = item.get("env_keys", [])
        if not isinstance(name, str) or not isinstance(persisted_env, dict):
            continue
        keys = [key for key in env_keys if isinstance(key, str)]
        # Old configurations contain plaintext env values. Migrate them on
        # first load, then rewrite the config with names only.
        for key, value in persisted_env.items():
            if isinstance(key, str) and isinstance(value, str) and value:
                set_secret(_env_secret_name(name, key), value)
                if key not in keys:
                    keys.append(key)
                migrated = True
        resolved: dict[str, str] = {}
        for key in keys:
            value = get_secret(_env_secret_name(name, key))
            if value:
                resolved[key] = value
        stored_args = [arg for arg in item.get("args", []) if isinstance(arg, str)]
        args = [_normalize_arg(arg) for arg in stored_args]
        if args != stored_args:
            migrated = True
        url = item.get("url")
        headers: dict[str, str] = {}
        for header in item.get("header_keys", []):
            if isinstance(header, str):
                value = get_secret(_header_secret_name(name, header))
                if value:
                    headers[header] = value
        bearer_token = (
            get_secret(_bearer_secret_name(name)) or "" if item.get("bearer_token") else ""
        )
        configs.append(
            MCPServerConfig(
                name=name,
                command=str(item.get("command", "")),
                args=args,
                env=resolved,
                enabled=bool(item.get("enabled", True)),
                url=url if isinstance(url, str) else "",
                headers=headers,
                bearer_token=bearer_token,
            )
        )
    if migrated:
        save_configs(configs)
    return configs


def save_configs(configs: list[MCPServerConfig]) -> None:
    persisted: list[dict[str, object]] = []
    for config in configs:
        for key, value in config.env.items():
            set_secret(_env_secret_name(config.name, key), value)
        for header, value in config.headers.items():
            set_secret(_header_secret_name(config.name, header), value)
        if config.bearer_token:
            set_secret(_bearer_secret_name(config.name), config.bearer_token)
        entry: dict[str, object] = {
            "name": config.name,
            "command": config.command,
            "args": config.args,
            "env": {},
            "env_keys": sorted(config.env),
            "enabled": config.enabled,
        }
        if config.url:
            entry["url"] = config.url
            entry["header_keys"] = sorted(config.headers)
            entry["bearer_token"] = bool(config.bearer_token)
        persisted.append(entry)
    CONFIG_PATH.write_text(json.dumps(persisted, ensure_ascii=False, indent=2))


@dataclass
class ServerConnection:
    config: MCPServerConfig
    connected: bool = False
    error: str | None = None
    tool_names: list[str] = field(default_factory=list)
    # the asyncio task keeping stdio_client()/ClientSession() open, and the
    # event that signals it to close them. anyio (used internally by
    # stdio_client) attaches its task groups to the task that opened them:
    # opening and closing must happen in the SAME task, hence using a
    # long-running task instead of two separate connect/disconnect
    # coroutines submitted independently to the loop.
    task: "asyncio.Task[None] | None" = field(default=None, repr=False)
    stop_event: asyncio.Event | None = field(default=None, repr=False)
    session: ClientSession | None = field(default=None, repr=False)
    instructions: str | None = None


def tool_key(server_name: str, tool_name: str) -> str:
    return f"{MCP_PREFIX}{server_name}__{tool_name}"


def server_environment(config: MCPServerConfig) -> dict[str, str]:
    environment = get_default_environment()
    for key in ("NPM_CONFIG_CACHE", "UV_CACHE_DIR"):
        if value := os.getenv(key):
            environment[key] = value
    environment.update(config.env)
    return environment


def _content_text(result: CallToolResult) -> tuple[str, tuple[str, ...]]:
    texts: list[str] = []
    images: list[str] = []
    for block in result.content:
        if isinstance(block, TextContent):
            texts.append(block.text)
        elif isinstance(block, ImageContent):
            images.append(f"data:{block.mime_type};base64,{block.data}")
        elif isinstance(block, EmbeddedResource):
            resource = block.resource
            if isinstance(resource, TextResourceContents):
                texts.append(resource.text)
            else:
                texts.append(f"[binary resource omitted: {resource.uri}]")
        elif isinstance(block, ResourceLink):
            texts.append(f"[resource: {block.uri}]")
        elif isinstance(block, AudioContent):
            texts.append(f"[audio content omitted: {block.mime_type}]")
    if texts:
        return "\n".join(texts), tuple(images)
    if images:
        return f"({len(images)} image(s) returned)", tuple(images)
    return "(no text content returned)", ()


def _model_schema(config: MCPServerConfig, tool: MCPTool) -> dict[str, object]:
    schema = copy.deepcopy(cast(dict[str, object], tool.input_schema or {}))
    if not schema:
        schema = {"type": "object", "properties": {}}
    argument = config.session_argument
    if argument:
        properties = schema.get("properties")
        if isinstance(properties, dict):
            cast(dict[str, object], properties).pop(argument, None)
        required = schema.get("required")
        if isinstance(required, list):
            schema["required"] = [item for item in cast(list[object], required) if item != argument]
    return schema


class MCPManager:
    """Background asyncio loop hosting all connected MCP sessions, with a
    fully synchronous API for the rest of the harness."""

    def __init__(self) -> None:
        self._loop = asyncio.new_event_loop()
        self._thread = threading.Thread(target=self._run_loop, daemon=True)
        self._thread.start()
        self.connections: dict[str, ServerConnection] = {}
        self.builtin_configs: dict[str, MCPServerConfig] = {}
        self._wanted: set[str] = set()
        self._reconnect_tasks: dict[str, asyncio.Task[None]] = {}
        self._locks: dict[str, asyncio.Lock] = {}

    def _run_loop(self) -> None:
        asyncio.set_event_loop(self._loop)
        self._loop.run_forever()

    def _run_coro[T](self, coro: Coroutine[Any, Any, T], timeout: float = CALL_TIMEOUT) -> T:
        future = asyncio.run_coroutine_threadsafe(coro, self._loop)
        return future.result(timeout=timeout)

    def _config(self, name: str) -> MCPServerConfig | None:
        builtin = self.builtin_configs.get(name)
        if builtin is not None:
            return builtin
        return next((c for c in load_configs() if c.name == name), None)

    def _lock(self, name: str) -> asyncio.Lock:
        lock = self._locks.get(name)
        if lock is None:
            lock = asyncio.Lock()
            self._locks[name] = lock
        return lock

    def _make_tool_fn(self, config: MCPServerConfig, mcp_tool_name: str) -> Callable[..., str]:
        server_name = config.name
        argument = config.session_argument

        def call(arguments: dict[str, object]) -> str:
            return self._run_coro(
                self._call_tool(server_name, mcp_tool_name, arguments),
                timeout=config.call_timeout + CONNECT_TIMEOUT + 5,
            )

        if argument is None:

            def fn(**kwargs: object) -> str:
                return call(dict(kwargs))

            return fn

        def session_fn(session_id: str | None = None, **kwargs: object) -> str:
            if not session_id:
                return f"error: MCP server '{server_name}' needs a conversation to run in"
            arguments = {key: value for key, value in kwargs.items() if key != argument}
            arguments[argument] = conversation_id_for(session_id)
            return call(arguments)

        return session_fn

    async def _call_tool(
        self, server_name: str, mcp_tool_name: str, arguments: dict[str, object]
    ) -> str:
        conn = self.connections.get(server_name)
        config = conn.config if conn is not None else self._config(server_name)
        if config is None:
            return f"error: MCP server '{server_name}' is not configured"
        attempts = 2 if config.transport == "http" else 1
        last_error = ""
        for attempt in range(attempts):
            conn = self.connections.get(server_name)
            if (conn is None or not conn.connected) and config.transport == "http":
                conn = await self._reconnect_now(config)
            if conn is None or not conn.connected or conn.session is None:
                reason = conn.error if conn is not None and conn.error else "not connected"
                return f"error (MCP server '{server_name}', tool {mcp_tool_name}): {reason}"
            try:
                result = await self._call_with_watch(conn, mcp_tool_name, arguments, config)
            except Exception as exc:
                last_error = f"{type(exc).__name__}: {exc}"
                if attempt + 1 < attempts:
                    await self._reconnect_now(config, force=True)
                continue
            text, images = _content_text(result)
            if result.is_error:
                return f"error (MCP server '{server_name}', tool {mcp_tool_name}): {text}"
            return ToolResult(text, images) if images else text
        return f"error (MCP server '{server_name}', tool {mcp_tool_name}): {last_error}"

    async def _call_with_watch(
        self,
        conn: ServerConnection,
        mcp_tool_name: str,
        arguments: dict[str, object],
        config: MCPServerConfig,
    ) -> CallToolResult:
        assert conn.session is not None
        call = asyncio.ensure_future(
            conn.session.call_tool(
                mcp_tool_name, arguments, read_timeout_seconds=config.call_timeout
            )
        )
        if conn.task is None:
            return await call
        done, _ = await asyncio.wait(
            {call, conn.task}, timeout=config.call_timeout, return_when=asyncio.FIRST_COMPLETED
        )
        if call in done:
            return call.result()
        call.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await call
        if conn.task in done:
            raise ConnectionError(f"connection to MCP server '{config.name}' was lost")
        raise TimeoutError(f"no answer within {config.call_timeout:.0f}s")

    def _register_tools(self, config: MCPServerConfig, mcp_tools: list[MCPTool]) -> None:
        server_name = config.name
        for key in [k for k in TOOLS_REGISTRY if k.startswith(f"{MCP_PREFIX}{server_name}__")]:
            del TOOLS_REGISTRY[key]

        for t in mcp_tools:
            key = tool_key(server_name, t.name)
            description = t.description or t.name
            TOOLS_REGISTRY[key] = Tool(
                schema=cast(
                    Any,
                    {
                        "type": "function",
                        "function": {
                            "name": key,
                            "description": f"{description} (via MCP server '{server_name}')",
                            "parameters": _model_schema(config, t),
                        },
                    },
                ),
                fn=self._make_tool_fn(config, t.name),
                read_only=False,
                trusted=config.trusted,
                session_aware=config.session_argument is not None,
            )

        rebuild_tools_list()

    @contextlib.asynccontextmanager
    async def _open_transport(self, config: MCPServerConfig) -> AsyncIterator[tuple[Any, Any]]:
        if config.transport == "http":
            async with (
                create_mcp_http_client(headers=_http_headers(config)) as http_client,
                streamable_http_client(config.url, http_client=http_client) as (read, write),
            ):
                yield read, write
        else:
            params = StdioServerParameters(
                command=config.command, args=config.args, env=server_environment(config)
            )
            async with stdio_client(params) as (read, write):
                yield read, write

    async def _server_task(
        self,
        config: MCPServerConfig,
        ready: "asyncio.Future[ServerConnection]",
        stop: asyncio.Event,
    ) -> None:
        """Long-running background task: opens the connection, keeps it open
        until the stop signal, then closes it, all within the same task
        (anyio constraint, see ServerConnection.task)."""
        try:
            async with (
                self._open_transport(config) as (read, write),
                ClientSession(read, write) as session,
            ):
                init = await session.initialize()
                result = await session.list_tools()
                self._register_tools(config, result.tools)
                if not ready.done():
                    ready.set_result(
                        ServerConnection(
                            config=config,
                            connected=True,
                            tool_names=[t.name for t in result.tools],
                            session=session,
                            instructions=getattr(init, "instructions", None),
                        )
                    )
                await stop.wait()
        except Exception as e:
            error = f"{type(e).__name__}: {e}"
            if not ready.done():
                # failed during the initial handshake - connect()/_start()
                # is still waiting on `ready` and will store its result
                # into self.connections itself once this resolves.
                ready.set_result(ServerConnection(config=config, error=error))
            else:
                # already connected (ready resolved successfully above)
                # when this task died - the underlying process crashing
                # mid-session, not a failed handshake. Nothing is waiting
                # on `ready` anymore at this point, so without this the
                # stale entry in self.connections would keep claiming
                # connected=True with a now-dead tool list: a call
                # against one of them would just hang until CALL_TIMEOUT
                # instead of failing immediately with a clear reason.
                current = self.connections.get(config.name)
                if current is None or current.stop_event in (None, stop):
                    self.connections[config.name] = ServerConnection(config=config, error=error)
                    self._clear_tools(config.name)
                    self._schedule_reconnect(config)

    async def _start(self, config: MCPServerConfig) -> ServerConnection:
        ready: asyncio.Future[ServerConnection] = self._loop.create_future()
        stop = asyncio.Event()
        task = asyncio.create_task(self._server_task(config, ready, stop))
        try:
            conn = await asyncio.wait_for(asyncio.shield(ready), timeout=CONNECT_TIMEOUT)
        except TimeoutError:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
            return ServerConnection(
                config=config, error=f"connection timed out after {CONNECT_TIMEOUT}s"
            )
        conn.task = task
        conn.stop_event = stop
        return conn

    async def _stop(self, conn: ServerConnection) -> None:
        if conn.stop_event is not None:
            conn.stop_event.set()
        if conn.task is not None:
            with contextlib.suppress(Exception):
                await conn.task

    async def _connect_async(self, config: MCPServerConfig) -> ServerConnection:
        async with self._lock(config.name):
            existing = self.connections.get(config.name)
            if existing is not None and existing.connected:
                await self._stop(existing)
            conn = await self._start(config)
            self.connections[config.name] = conn
            if not conn.connected:
                self._schedule_reconnect(config)
            return conn

    async def _reconnect_now(
        self, config: MCPServerConfig, force: bool = False
    ) -> ServerConnection | None:
        if config.name not in self._wanted:
            return self.connections.get(config.name)
        async with self._lock(config.name):
            current = self.connections.get(config.name)
            if current is not None and current.connected and not force:
                return current
            if current is not None and current.connected:
                await self._stop(current)
            conn = await self._start(config)
            self.connections[config.name] = conn
            return conn

    def _schedule_reconnect(self, config: MCPServerConfig) -> None:
        if config.transport != "http" or config.name not in self._wanted:
            return
        existing = self._reconnect_tasks.get(config.name)
        if existing is not None and not existing.done():
            return
        self._reconnect_tasks[config.name] = asyncio.ensure_future(self._reconnect_loop(config))

    async def _reconnect_loop(self, config: MCPServerConfig) -> None:
        delay = RECONNECT_INITIAL_DELAY
        while config.name in self._wanted:
            await asyncio.sleep(delay)
            if config.name not in self._wanted:
                return
            current = self.connections.get(config.name)
            if current is not None and current.connected:
                return
            conn = await self._reconnect_now(config)
            if conn is not None and conn.connected:
                logger.info("reconnected to MCP server '%s'", config.name)
                return
            delay = min(delay * 2, RECONNECT_MAX_DELAY)

    def _clear_tools(self, server_name: str) -> None:
        for key in [k for k in TOOLS_REGISTRY if k.startswith(f"{MCP_PREFIX}{server_name}__")]:
            del TOOLS_REGISTRY[key]
        rebuild_tools_list()

    # ---- Synchronous API called by triton.api / main.py --------------------

    def connect(self, name: str) -> ServerConnection:
        config = self._config(name)
        if config is None:
            raise KeyError(name)
        self._wanted.add(name)
        return self._run_coro(self._connect_async(config), timeout=CONNECT_TIMEOUT + CALL_TIMEOUT)

    def reconnect(self, name: str) -> ServerConnection:
        return self.connect(name)

    def disconnect(self, name: str) -> None:
        self._wanted.discard(name)
        reconnect_task = self._reconnect_tasks.pop(name, None)
        if reconnect_task is not None:
            self._loop.call_soon_threadsafe(reconnect_task.cancel)
        conn = self.connections.get(name)
        if conn and conn.connected:
            self._run_coro(self._stop(conn))
        self._clear_tools(name)
        self.connections.pop(name, None)

    def register_builtin(self, config: MCPServerConfig) -> ServerConnection:
        self.builtin_configs[config.name] = config
        return self.connect(config.name)

    def unregister_builtin(self, name: str) -> None:
        if self.builtin_configs.pop(name, None) is not None:
            self.disconnect(name)

    def is_builtin(self, name: str) -> bool:
        return name in self.builtin_configs

    def trusted_instructions(self) -> list[tuple[str, str]]:
        out: list[tuple[str, str]] = []
        for name, config in self.builtin_configs.items():
            conn = self.connections.get(name)
            if config.trusted and conn is not None and conn.connected and conn.instructions:
                out.append((name, conn.instructions))
        return out

    def connect_all_enabled(self) -> None:
        for config in load_configs():
            if config.enabled and config.name not in self.builtin_configs:
                try:
                    self.connect(config.name)
                except Exception as e:
                    self.connections[config.name] = ServerConnection(
                        config=config, error=f"{type(e).__name__}: {e}"
                    )

    def disconnect_all(self) -> None:
        for name in list(self.connections):
            self.disconnect(name)

    def _status_entry(self, config: MCPServerConfig, builtin: bool) -> ServerStatus:
        conn = self.connections.get(config.name)
        entry: ServerStatus = {
            "name": config.name,
            "command": config.command,
            "args": config.args,
            "enabled": config.enabled,
            "connected": bool(conn and conn.connected),
            "error": conn.error if conn else None,
            "tools": conn.tool_names if conn else [],
            "transport": config.transport,
            "builtin": builtin,
        }
        if config.url:
            entry["url"] = config.url
        return entry

    def builtin_status(self) -> list[ServerStatus]:
        return [self._status_entry(config, True) for config in self.builtin_configs.values()]

    def status(self) -> list[ServerStatus]:
        out = self.builtin_status()
        for config in load_configs():
            if config.name not in self.builtin_configs:
                out.append(self._status_entry(config, False))
        return out

    def _ensure_not_builtin(self, *names: str) -> None:
        for name in names:
            if name in self.builtin_configs:
                raise BuiltinServerError(f"'{name}' is a built-in MCP server and can't be changed")

    def add_server(self, config: MCPServerConfig) -> ServerConnection | None:
        if config.name in self.builtin_configs:
            raise ValueError(f"a server named '{config.name}' already exists (built-in)")
        configs = load_configs()
        if any(c.name == config.name for c in configs):
            raise ValueError(f"a server named '{config.name}' already exists")
        configs.append(config)
        save_configs(configs)
        return self.connect(config.name) if config.enabled else None

    def remove_server(self, name: str) -> None:
        self._ensure_not_builtin(name)
        self.disconnect(name)
        save_configs([c for c in load_configs() if c.name != name])

    def set_enabled(self, name: str, enabled: bool) -> ServerConnection | None:
        self._ensure_not_builtin(name)
        configs = load_configs()
        found = False
        for c in configs:
            if c.name == name:
                c.enabled = enabled
                found = True
        if not found:
            raise KeyError(name)
        save_configs(configs)
        if enabled:
            return self.connect(name)
        self.disconnect(name)
        return None

    def update_server(self, name: str, config: MCPServerConfig) -> ServerConnection | None:
        self._ensure_not_builtin(name)
        if config.name in self.builtin_configs:
            raise ValueError(f"a server named '{config.name}' already exists (built-in)")
        configs = load_configs()
        existing = next((c for c in configs if c.name == name), None)
        if existing is None:
            raise KeyError(name)
        if config.name != name and any(c.name == config.name for c in configs):
            raise ValueError(f"a server named '{config.name}' already exists")
        updated = MCPServerConfig(
            name=config.name,
            command=config.command,
            args=config.args,
            env={**existing.env, **config.env},
            enabled=config.enabled,
            url=config.url,
            headers={**existing.headers, **config.headers} if config.url else {},
            bearer_token=(config.bearer_token or existing.bearer_token) if config.url else "",
        )
        configs = [updated if c.name == name else c for c in configs]
        save_configs(configs)
        self.disconnect(name)
        return self.connect(updated.name) if updated.enabled else None


manager = MCPManager()
