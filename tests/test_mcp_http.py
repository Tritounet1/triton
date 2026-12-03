import base64
import socket
import threading
import time
from collections.abc import Iterator
from typing import Any, cast

import pytest
import uvicorn
from mcp.server.mcpserver import MCPServer
from mcp.types import ImageContent, TextContent
from starlette.types import ASGIApp, Receive, Scope, Send

from triton import mcp_client
from triton.mcp_client import BuiltinServerError, MCPManager, MCPServerConfig
from triton.tools import TOOLS_REGISTRY, invoke_tool, tool_result_images

TOKEN = "test-token"
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)


def _build_app() -> ASGIApp:
    server = MCPServer("fake-forma", instructions="Always work in millimetres.")

    @server.tool()
    def forma_eval(code: str, conversation_id: str = "default") -> str:
        return f"{conversation_id}:{code}"

    @server.tool()
    def show_scene(conversation_id: str = "default") -> list[TextContent | ImageContent]:
        text = f'scene saved\n{{"scene_id":"scene-001","conversation_id":"{conversation_id}"}}'
        return [
            TextContent(type="text", text=text),
            ImageContent(type="image", data=base64.b64encode(PNG).decode(), mime_type="image/png"),
        ]

    inner = server.streamable_http_app(json_response=True, stateless_http=True)

    async def app(scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            headers = dict(scope["headers"])
            if headers.get(b"authorization") != f"Bearer {TOKEN}".encode():
                await send({"type": "http.response.start", "status": 401, "headers": []})
                await send({"type": "http.response.body", "body": b"unauthorized"})
                return
        await inner(scope, receive, send)

    return app


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class _Server:
    def __init__(self, port: int) -> None:
        self.port = port
        self._server: uvicorn.Server | None = None
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        config = uvicorn.Config(_build_app(), port=self.port, log_level="error", lifespan="on")
        self._server = uvicorn.Server(config)
        self._thread = threading.Thread(target=self._server.run, daemon=True)
        self._thread.start()
        deadline = time.monotonic() + 10
        while not self._server.started:
            if time.monotonic() > deadline:
                raise RuntimeError("fake MCP server did not start")
            time.sleep(0.02)

    def stop(self) -> None:
        assert self._server is not None and self._thread is not None
        self._server.should_exit = True
        self._thread.join(timeout=10)


@pytest.fixture
def http_server() -> Iterator[_Server]:
    server = _Server(_free_port())
    server.start()
    yield server
    if server._thread is not None and server._thread.is_alive():
        server.stop()


@pytest.fixture
def manager(monkeypatch, tmp_path) -> Iterator[MCPManager]:
    monkeypatch.setattr(mcp_client, "CONFIG_PATH", tmp_path / "mcp_servers.json")
    monkeypatch.setattr(mcp_client, "RECONNECT_INITIAL_DELAY", 0.05)
    m = MCPManager()
    yield m
    for name in list(m.builtin_configs):
        m.unregister_builtin(name)
    m.disconnect_all()


def _config(server: _Server, token: str = TOKEN) -> MCPServerConfig:
    return MCPServerConfig(
        name="fake",
        url=f"http://127.0.0.1:{server.port}/mcp",
        bearer_token=token,
        trusted=True,
        session_argument="conversation_id",
        call_timeout=10,
    )


def test_builtin_http_server_registers_trusted_tools_without_the_session_argument(
    manager, http_server
):
    conn = manager.register_builtin(_config(http_server))

    assert conn.connected, conn.error
    tool = TOOLS_REGISTRY["mcp__fake__forma_eval"]
    assert tool.trusted and tool.session_aware
    parameters = cast(dict[str, Any], cast(dict[str, Any], tool.schema)["function"]["parameters"])
    assert "conversation_id" not in parameters["properties"]
    assert "conversation_id" not in parameters.get("required", [])
    assert manager.trusted_instructions() == [("fake", "Always work in millimetres.")]


def test_the_session_id_is_injected_and_overrides_a_model_supplied_value(manager, http_server):
    manager.register_builtin(_config(http_server))
    tool = TOOLS_REGISTRY["mcp__fake__forma_eval"]

    result = invoke_tool(
        tool,
        "mcp__fake__forma_eval",
        {"code": "box()", "conversation_id": "someone-else"},
        "2026-12-03_101010-abc",
    )

    assert result == "2026-12-03_101010-abc:box()"


def test_image_content_is_returned_alongside_the_text(manager, http_server):
    manager.register_builtin(_config(http_server))

    result = invoke_tool(
        TOOLS_REGISTRY["mcp__fake__show_scene"], "mcp__fake__show_scene", {}, "session-1"
    )

    assert result.splitlines()[-1] == '{"scene_id":"scene-001","conversation_id":"session-1"}'
    assert tool_result_images(result) == (
        f"data:image/png;base64,{base64.b64encode(PNG).decode()}",
    )


def test_a_wrong_bearer_token_fails_to_connect(manager, http_server):
    conn = manager.register_builtin(_config(http_server, token="wrong"))

    assert not conn.connected
    assert conn.error
    assert "mcp__fake__forma_eval" not in TOOLS_REGISTRY


def test_builtin_servers_are_listed_and_cannot_be_changed(manager, http_server):
    manager.register_builtin(_config(http_server))

    [entry] = manager.status()
    assert entry["builtin"] is True
    assert entry["transport"] == "http"
    with pytest.raises(BuiltinServerError):
        manager.remove_server("fake")
    with pytest.raises(BuiltinServerError):
        manager.set_enabled("fake", False)
    with pytest.raises(ValueError):
        manager.add_server(MCPServerConfig(name="fake", command="npx"))
    assert "mcp__fake__forma_eval" in TOOLS_REGISTRY


def test_the_client_reconnects_after_the_server_restarts(manager, http_server):
    manager.register_builtin(_config(http_server))
    tool = TOOLS_REGISTRY["mcp__fake__forma_eval"]

    http_server.stop()
    down = invoke_tool(tool, "mcp__fake__forma_eval", {"code": "a"}, "s1")
    assert down.startswith("error")

    http_server.start()
    deadline = time.monotonic() + 10
    result = ""
    while time.monotonic() < deadline:
        result = invoke_tool(
            TOOLS_REGISTRY.get("mcp__fake__forma_eval", tool),
            "mcp__fake__forma_eval",
            {"code": "b"},
            "s1",
        )
        if result == "s1:b":
            break
        time.sleep(0.1)
    assert result == "s1:b"
    assert manager.connections["fake"].connected


def test_http_servers_persist_their_url_and_keep_secrets_out_of_the_file(manager, tmp_path):
    manager.add_server(
        MCPServerConfig(
            name="remote",
            url="https://example.invalid/mcp",
            headers={"X-Api-Key": "secret-header"},
            bearer_token="secret-token",
            enabled=False,
        )
    )

    raw = (tmp_path / "mcp_servers.json").read_text()
    assert "secret" not in raw
    [config] = mcp_client.load_configs()
    assert config.url == "https://example.invalid/mcp"
    assert config.headers == {"X-Api-Key": "secret-header"}
    assert config.bearer_token == "secret-token"
    assert config.transport == "http"


def test_conversation_ids_are_sanitized_to_the_forma_pattern():
    assert mcp_client.conversation_id_for("2026-12-03_101010-abc") == "2026-12-03_101010-abc"
    assert mcp_client.conversation_id_for("../x y") == "s___x_y"
    assert mcp_client.CONVERSATION_ID_PATTERN.fullmatch(mcp_client.conversation_id_for("é" * 300))
