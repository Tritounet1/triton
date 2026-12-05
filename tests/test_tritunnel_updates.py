import importlib.util
import io
import json
import subprocess
import sys
import tarfile
from pathlib import Path

import pytest
import requests
from fastapi.testclient import TestClient

import server
from triton import mcp_client
from triton.api import state
from triton.api import tritunnel as tritunnel_api
from triton.deployment import DeploymentProfile
from triton.tritunnel import TritunnelConfig, load_tritunnel_config

SUPERVISOR_PATH = Path(__file__).resolve().parents[1] / "tritunnel" / "supervisor.py"
spec = importlib.util.spec_from_file_location("tritunnel_supervisor", SUPERVISOR_PATH)
assert spec and spec.loader
supervisor = importlib.util.module_from_spec(spec)
sys.modules["tritunnel_supervisor"] = supervisor
spec.loader.exec_module(supervisor)


class FakeResponse:
    def __init__(self, status_code: int, payload: object):
        self.status_code = status_code
        self.ok = status_code < 400
        self.payload = payload
        self.text = json.dumps(payload)

    def json(self) -> object:
        return self.payload


def test_config_reads_the_optional_control_url(monkeypatch):
    monkeypatch.setenv("TRITUNNEL_MCP_URL", "http://workspace:7070/mcp")
    monkeypatch.setenv("TRITUNNEL_MCP_TOKEN", "t")
    monkeypatch.delenv("TRITUNNEL_CONTROL_URL", raising=False)
    assert load_tritunnel_config() == TritunnelConfig(url="http://workspace:7070/mcp", token="t")
    monkeypatch.setenv("TRITUNNEL_CONTROL_URL", "http://workspace:7071/")
    config = load_tritunnel_config()
    assert config is not None and config.control_url == "http://workspace:7071"
    monkeypatch.setenv("TRITUNNEL_CONTROL_URL", "workspace:7071")
    with pytest.raises(ValueError):
        load_tritunnel_config()


def test_status_reports_a_disabled_tritunnel(monkeypatch):
    monkeypatch.setattr(state, "TRITUNNEL_CONFIG", None)
    with TestClient(server.app) as client:
        response = client.get("/tritunnel/status")
        update = client.post("/tritunnel/update")
    assert response.json()["enabled"] is False
    assert update.status_code == 404


@pytest.fixture
def control(monkeypatch):
    monkeypatch.setattr(state, "DEPLOYMENT_PROFILE", DeploymentProfile.DESKTOP)
    monkeypatch.setattr(
        state,
        "TRITUNNEL_CONFIG",
        TritunnelConfig(
            url="http://workspace:7070/mcp", token="secret", control_url="http://workspace:7071"
        ),
    )
    calls: list[tuple[str, str, dict[str, str]]] = []
    answers: dict[str, FakeResponse] = {}

    def fake_request(method, url, headers, timeout):
        calls.append((method, url, headers))
        answer = answers.get(url)
        if answer is None:
            raise requests.ConnectionError("down")
        return answer

    monkeypatch.setattr(tritunnel_api.requests, "request", fake_request)
    reconnects: list[str] = []
    monkeypatch.setattr(mcp_client.manager, "is_builtin", lambda name: True)
    monkeypatch.setattr(mcp_client.manager, "reconnect", reconnects.append)
    return calls, answers, reconnects


def test_status_merges_the_supervisor_state(control):
    calls, answers, _ = control
    answers["http://workspace:7071/status"] = FakeResponse(200, {"version": "0.4.0"})
    with TestClient(server.app) as client:
        body = client.get("/tritunnel/status").json()
    assert body["enabled"] and body["updatable"]
    assert body["supervisor"] == {"version": "0.4.0"}
    assert calls[0][2] == {"Authorization": "Bearer secret"}


def test_status_survives_an_unreachable_supervisor(control):
    with TestClient(server.app) as client:
        body = client.get("/tritunnel/status").json()
    assert body["supervisor"] is None
    assert body["error"] == "the Tritunnel supervisor is unreachable"


def test_update_reconnects_the_mcp_server(control):
    _, answers, reconnects = control
    answers["http://workspace:7071/update"] = FakeResponse(200, {"source": "installed"})
    with TestClient(server.app) as client:
        response = client.post("/tritunnel/update")
    assert response.json() == {"source": "installed"}
    assert reconnects == ["tritunnel"]


def test_failed_update_keeps_the_mcp_connection(control):
    _, answers, reconnects = control
    answers["http://workspace:7071/update"] = FakeResponse(502, {"error": "registry down"})
    with TestClient(server.app) as client:
        response = client.post("/tritunnel/update")
    assert response.status_code == 502
    assert response.json() == {"error": "registry down"}
    assert reconnects == []


def test_parse_image():
    ref = supervisor.parse_image("ghcr.io/tritounet1/tritunnel:latest")
    assert (ref.registry, ref.repository, ref.reference) == (
        "ghcr.io",
        "tritounet1/tritunnel",
        "latest",
    )
    assert supervisor.parse_image("ghcr.io/a/b").reference == "latest"
    assert supervisor.parse_image("ghcr.io/a/b@sha256:abc").reference == "sha256:abc"
    with pytest.raises(supervisor.SupervisorError):
        supervisor.parse_image("tritunnel:latest")


def test_pick_manifest_matches_the_platform():
    index = {
        "manifests": [
            {"digest": "sha256:amd", "platform": {"os": "linux", "architecture": "amd64"}},
            {"digest": "sha256:arm", "platform": {"os": "linux", "architecture": "arm64"}},
            {"digest": "sha256:att", "platform": {"os": "unknown", "architecture": "unknown"}},
        ]
    }
    assert supervisor.pick_manifest(index, "arm64") == "sha256:arm"
    with pytest.raises(supervisor.SupervisorError):
        supervisor.pick_manifest(index, "riscv64")


def _layer(tmp_path: Path, name: str, content: bytes) -> Path:
    layer = tmp_path / "layer.tar.gz"
    with tarfile.open(layer, "w:gz") as archive:
        info = tarfile.TarInfo(name)
        info.size = len(content)
        archive.addfile(info, io.BytesIO(content))
    return layer


def test_extract_binary_finds_the_client(tmp_path):
    target = tmp_path / "tritunnel"
    assert supervisor.extract_binary(_layer(tmp_path, "usr/local/bin/tritunnel", b"bin"), target)
    assert target.read_bytes() == b"bin"
    assert target.stat().st_mode & 0o111
    other = tmp_path / "other"
    layer = _layer(tmp_path, "usr/local/bin/tritunnel-server", b"srv")
    assert not supervisor.extract_binary(layer, other)


def _script(path: Path, version: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"#!/bin/sh\necho {version}\n")
    path.chmod(0o755)
    return path


def test_a_new_bundled_binary_drops_the_installed_override(tmp_path):
    bundled = _script(tmp_path / "bundled" / "tritunnel", "0.4.0")
    sup = supervisor.Supervisor(bundled=bundled, data_dir=tmp_path / "data")
    sup.prepare()
    _script(sup.override, "0.5.0")
    sup.save_state({**sup.load_state(), "installed": {"version": "0.5.0"}})
    sup.prepare()
    assert sup.active_binary() == sup.override
    assert sup.status()["version"] == "0.5.0"

    _script(bundled, "0.6.0")
    sup.prepare()
    assert sup.active_binary() == bundled
    assert sup.status()["source"] == "bundled"
    assert sup.status()["version"] == "0.6.0"


def test_update_skips_the_restart_when_the_binary_is_unchanged(tmp_path, monkeypatch):
    bundled = _script(tmp_path / "bundled" / "tritunnel", "0.4.0")
    sup = supervisor.Supervisor(bundled=bundled, data_dir=tmp_path / "data")
    sup.prepare()
    restarts: list[bool] = []
    monkeypatch.setattr(sup, "restart", lambda: restarts.append(True))

    def candidate(content: Path):
        def fetch():
            sup.candidate.write_bytes(content.read_bytes())
            return {
                "digest": "sha256:remote",
                "revision": "abc",
                "created": None,
                "source": None,
                "version": "0.4.0",
                "sha256": supervisor.sha256_file(sup.candidate),
            }

        return fetch

    monkeypatch.setattr(sup, "fetch_candidate", candidate(bundled))
    status = sup.update()
    assert restarts == []
    assert status["source"] == "bundled"
    assert status["latest"]["update_available"] is False

    newer = _script(tmp_path / "newer", "0.5.0")
    monkeypatch.setattr(sup, "fetch_candidate", candidate(newer))
    status = sup.update()
    assert restarts == [True]
    assert status["source"] == "installed"
    assert status["updating"] is False
    assert subprocess.run([sup.override], capture_output=True, text=True).stdout.strip() == "0.5.0"
