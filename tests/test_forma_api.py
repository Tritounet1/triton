import json
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import ClassVar

import pytest
from fastapi.testclient import TestClient

import server
from triton import mcp_client
from triton.api import forma as forma_api
from triton.api import state, tool_runtime
from triton.deployment import DeploymentProfile, WebAuthConfig
from triton.forma import FormaConfig, forma_mcp_config, is_valid_version, load_forma_config
from triton.storage import sessions
from triton.tools import TOOLS_REGISTRY, Tool

SESSION = "2026-12-03_101010-abcdef1234"
GLB = b"glTF\x02\x00\x00\x00fake-glb"
PNG = b"\x89PNG\r\n\x1a\nfake-png"


class _FakeForma(BaseHTTPRequestHandler):
    calls: ClassVar[list[tuple[str, str, str | None]]] = []

    def _send(self, status: int, payload: object) -> None:
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _handle(self) -> None:
        self.calls.append((self.command, self.path, self.headers.get("Authorization")))
        if self.path == "/health":
            return self._send(200, {"ok": True, "forma": "1.2.3"})
        if self.headers.get("Authorization") != "Bearer forma-token":
            return self._send(401, {"error": "unauthorized"})
        if self.path == "/versions":
            return self._send(200, {"active": "1.2.3", "installed": ["1.2.3"]})
        if self.path == "/versions/1.2.4/activate":
            return self._send(404, {"error": "Forma 1.2.4 is not installed"})
        if self.path == "/versions/1.2.3/activate":
            return self._send(200, {"ok": True, "active": "1.2.3"})
        if self.path == f"/conversations/{SESSION}/scenes":
            return self._send(
                200,
                {
                    "conversation_id": SESSION,
                    "scenes": [
                        {
                            "id": "scene-001",
                            "index": 1,
                            "title": "Chair",
                            "urls": {
                                "glb": f"/conversations/{SESSION}/scenes/scene-001.glb",
                                "png": f"/conversations/{SESSION}/scenes/scene-001.png",
                                "stl": f"/conversations/{SESSION}/scenes/scene-001.stl",
                            },
                        }
                    ],
                    "hidden": [],
                    "evals": 2,
                },
            )
        if self.path == f"/conversations/{SESSION}/scenes/scene-001.glb":
            self.send_response(200)
            self.send_header("Content-Type", "model/gltf-binary")
            self.send_header("Content-Length", str(len(GLB)))
            self.end_headers()
            self.wfile.write(GLB)
            return None
        if self.path == f"/conversations/{SESSION}/previews/preview-0001.png":
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(PNG)))
            self.end_headers()
            self.wfile.write(PNG)
            return None
        if self.command == "DELETE" and self.path == f"/conversations/{SESSION}":
            return self._send(200, {"ok": True})
        return self._send(404, {"error": "not found"})

    do_GET = _handle
    do_POST = _handle
    do_DELETE = _handle


@pytest.fixture
def fake_forma() -> Iterator[str]:
    _FakeForma.calls = []
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), _FakeForma)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{httpd.server_address[1]}"
    httpd.shutdown()


@pytest.fixture
def web_client(monkeypatch, fake_forma) -> Iterator[TestClient]:
    monkeypatch.setattr(state, "DEPLOYMENT_PROFILE", DeploymentProfile.WEB)
    monkeypatch.setattr(
        state,
        "WEB_AUTH_CONFIG",
        WebAuthConfig(username="admin", password="password", session_secret="test-secret"),
    )
    monkeypatch.setattr(state, "REMOTE_WORKSPACE_CONFIG", None)
    monkeypatch.setattr(state, "FORMA_CONFIG", FormaConfig(url=fake_forma, token="forma-token"))
    refreshed: list[str] = []
    monkeypatch.setattr(mcp_client.manager, "register_builtin", lambda config: _connected(config))
    monkeypatch.setattr(mcp_client.manager, "unregister_builtin", lambda _name: None)
    monkeypatch.setattr(forma_api, "_refresh_forma_server", lambda: refreshed.append("forma"))
    with TestClient(server.app) as client:
        assert (
            client.post(
                "/auth/login", json={"username": "admin", "password": "password"}
            ).status_code
            == 200
        )
        client.refreshed = refreshed  # pyright: ignore[reportAttributeAccessIssue]
        yield client


def _connected(config: mcp_client.MCPServerConfig) -> mcp_client.ServerConnection:
    return mcp_client.ServerConnection(config=config, connected=True)


def test_status_reports_enabled_and_the_active_version(web_client):
    response = web_client.get("/forma/status")

    assert response.json() == {"enabled": True, "connected": False, "active_version": "1.2.3"}


def test_forma_routes_need_web_authentication(monkeypatch, fake_forma):
    monkeypatch.setattr(state, "DEPLOYMENT_PROFILE", DeploymentProfile.WEB)
    monkeypatch.setattr(
        state, "WEB_AUTH_CONFIG", WebAuthConfig(username="a", password="b", session_secret="c")
    )
    monkeypatch.setattr(state, "FORMA_CONFIG", FormaConfig(url=fake_forma, token="forma-token"))
    monkeypatch.setattr(mcp_client.manager, "register_builtin", _connected)
    monkeypatch.setattr(mcp_client.manager, "unregister_builtin", lambda _name: None)

    with TestClient(server.app) as client:
        assert client.get("/forma/versions").status_code == 401


def test_disabled_forma_hides_everything_but_status(monkeypatch):
    monkeypatch.setattr(state, "FORMA_CONFIG", None)

    with TestClient(server.app) as client:
        status = client.get("/forma/status")
        versions = client.get("/forma/versions")
        scenes = client.get(f"/forma/sessions/{SESSION}/scenes")

    assert status.json()["enabled"] is False
    assert versions.status_code == 404
    assert scenes.status_code == 404


def test_versions_are_proxied_with_the_bearer_token(web_client):
    response = web_client.get("/forma/versions")

    assert response.json() == {"active": "1.2.3", "installed": ["1.2.3"]}
    assert ("GET", "/versions", "Bearer forma-token") in _FakeForma.calls


def test_upstream_errors_keep_their_status_and_json(web_client):
    response = web_client.post("/forma/versions/1.2.4/activate")

    assert response.status_code == 404
    assert response.json() == {"error": "Forma 1.2.4 is not installed"}
    assert web_client.refreshed == []


def test_activation_refreshes_the_forma_mcp_server(web_client):
    response = web_client.post("/forma/versions/1.2.3/activate")

    assert response.status_code == 200
    assert web_client.refreshed == ["forma"]


@pytest.mark.parametrize("version", ["latest", "1.2", "1.2.3;rm", "..%2F..", "01.2.3"])
def test_invalid_versions_never_reach_forma(web_client, version):
    response = web_client.post(f"/forma/versions/{version}/install")

    assert response.status_code in {400, 404, 405}
    assert not any("install" in path for _, path, _ in _FakeForma.calls)


def test_scene_urls_are_rewritten_to_triton_routes(web_client):
    response = web_client.get(f"/forma/sessions/{SESSION}/scenes")

    [scene] = response.json()["scenes"]
    assert scene["urls"] == {
        ext: f"/forma/sessions/{SESSION}/scenes/scene-001.{ext}" for ext in ("glb", "png", "stl")
    }
    assert response.json()["evals"] == 2


def test_scene_files_are_streamed_with_a_download_name(web_client):
    response = web_client.get(f"/forma/sessions/{SESSION}/scenes/scene-001.glb")

    assert response.status_code == 200
    assert response.content == GLB
    assert response.headers["content-type"] == "model/gltf-binary"
    assert f'filename="{SESSION}-scene-001.glb"' in response.headers["content-disposition"]


def test_preview_sheets_are_streamed_inline(web_client):
    response = web_client.get(f"/forma/sessions/{SESSION}/previews/preview-0001.png")

    assert response.status_code == 200
    assert response.content == PNG
    assert response.headers["content-type"] == "image/png"
    assert "content-disposition" not in response.headers


def test_missing_preview_is_a_404(web_client):
    response = web_client.get(f"/forma/sessions/{SESSION}/previews/preview-0002.png")

    assert response.status_code == 404


@pytest.mark.parametrize(
    "path",
    [
        f"/forma/sessions/{SESSION}/previews/preview-1.png",
        f"/forma/sessions/{SESSION}/previews/preview-0001.glb",
        f"/forma/sessions/{SESSION}/previews/scene-001.png",
        f"/forma/sessions/{SESSION}/previews/..%2Fscenes%2Fscene-001.png",
        f"/forma/sessions/{SESSION}/scenes/scene-1.glb",
        f"/forma/sessions/{SESSION}/scenes/scene-001.obj",
        f"/forma/sessions/{SESSION}/scenes/..%2Fsecret.glb",
        "/forma/sessions/-bad/scenes/scene-001.glb",
        "/forma/sessions/a%20b/scenes",
    ],
)
def test_scene_routes_validate_ids_strictly(web_client, path):
    response = web_client.get(path)

    assert response.status_code in {400, 404}
    assert not any("/conversations/" in p for _, p, _ in _FakeForma.calls)


def test_deleting_a_session_deletes_its_forma_conversation(web_client):
    path = sessions.session_path(SESSION)
    sessions.save_session(path, [{"role": "system", "content": "x"}])

    response = web_client.delete(f"/sessions/{SESSION}")

    assert response.status_code == 200
    assert ("DELETE", f"/conversations/{SESSION}", "Bearer forma-token") in _FakeForma.calls


def test_forma_builtin_cannot_be_changed_through_the_mcp_api(monkeypatch):
    monkeypatch.setattr(
        mcp_client.manager,
        "builtin_configs",
        {"forma": forma_mcp_config(FormaConfig(url="http://forma:3000", token="t"))},
    )
    monkeypatch.setattr(state, "DEPLOYMENT_PROFILE", DeploymentProfile.DESKTOP)

    with TestClient(server.app) as client:
        deleted = client.delete("/mcp/servers/forma")
        toggled = client.put("/mcp/servers/forma", json={"enabled": False})
        added = client.post("/mcp/servers", json={"name": "forma", "command": "npx"})
        listed = client.get("/mcp/servers")

    assert deleted.status_code == 403
    assert toggled.status_code == 403
    assert added.status_code == 409
    assert listed.json()[0]["name"] == "forma"
    assert listed.json()[0]["builtin"] is True


def test_trusted_local_mcp_tools_are_offered_in_the_web_profile(monkeypatch):
    monkeypatch.setattr(state, "DEPLOYMENT_PROFILE", DeploymentProfile.WEB)
    monkeypatch.setattr(state, "REMOTE_WORKSPACE_CONFIG", None)
    tool = Tool(
        schema={"type": "function", "function": {"name": "mcp__forma__forma_eval"}},
        fn=lambda **_: "ok",
        read_only=False,
        trusted=True,
    )
    monkeypatch.setitem(TOOLS_REGISTRY, "mcp__forma__forma_eval", tool)
    monkeypatch.setitem(
        TOOLS_REGISTRY,
        "mcp__other__x",
        Tool(
            schema={"type": "function", "function": {"name": "mcp__other__x"}},
            fn=lambda **_: "",
            read_only=False,
        ),
    )
    runtime = tool_runtime.ServerToolRuntime(None, SESSION, None)

    names = {schema["function"]["name"] for schema in runtime.schemas()}

    assert "mcp__forma__forma_eval" in names
    assert "mcp__other__x" not in names
    assert runtime.resolve("mcp__forma__forma_eval") is tool
    assert runtime.unavailable_reason("mcp__forma__forma_eval") is None


def test_forma_config_needs_both_variables(monkeypatch):
    monkeypatch.setenv("FORMA_URL", "http://forma:3000/")
    monkeypatch.delenv("FORMA_TOKEN", raising=False)
    assert load_forma_config() is None
    monkeypatch.setenv("FORMA_TOKEN", "t")
    config = load_forma_config()
    assert config is not None and config.url == "http://forma:3000"
    mcp = forma_mcp_config(config)
    assert mcp.url == "http://forma:3000/mcp" and mcp.trusted
    assert mcp.session_argument == "conversation_id"


def test_version_validation_matches_forma_semver():
    assert is_valid_version("1.2.3")
    assert is_valid_version("1.2.3-beta.1")
    assert not is_valid_version("v1.2.3")
    assert not is_valid_version("1.2.3+build")
