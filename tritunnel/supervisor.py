import hashlib
import hmac
import json
import os
import platform
import shutil
import signal
import socket
import subprocess
import tarfile
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

BUNDLED_BINARY = Path(
    os.environ.get("TRITUNNEL_BUNDLED_BINARY", "/opt/tritunnel/bundled/tritunnel")
)
DATA_DIR = Path(os.environ.get("TRITUNNEL_DATA_DIR", "/data"))
IMAGE = os.environ.get("TRITUNNEL_IMAGE", "ghcr.io/tritounet1/tritunnel:latest")
CONTROL_LISTEN = os.environ.get("TRITUNNEL_CONTROL_LISTEN", "0.0.0.0:7071")
MCP_LISTEN = os.environ.get("TRITUNNEL_MCP_LISTEN", "0.0.0.0:7070")
BINARY_PATHS = ("usr/local/bin/tritunnel", "./usr/local/bin/tritunnel")
INDEX_TYPES = (
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
)
MANIFEST_TYPES = (
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.v2+json",
)
HTTP_TIMEOUT = 60


class SupervisorError(Exception):
    pass


@dataclass(frozen=True)
class ImageRef:
    registry: str
    repository: str
    reference: str


@dataclass(frozen=True)
class RemoteImage:
    digest: str
    layers: list[str]
    revision: str | None
    created: str | None
    source: str | None


def parse_image(image: str) -> ImageRef:
    registry, _, rest = image.partition("/")
    if not rest or "." not in registry:
        raise SupervisorError(f"unsupported image reference: {image}")
    if "@" in rest:
        repository, _, reference = rest.partition("@")
    else:
        repository, _, reference = rest.rpartition(":") if ":" in rest else (rest, "", "latest")
    return ImageRef(registry=registry, repository=repository, reference=reference or "latest")


def current_arch() -> str:
    machine = platform.machine().lower()
    return {"x86_64": "amd64", "amd64": "amd64", "aarch64": "arm64", "arm64": "arm64"}.get(
        machine, machine
    )


def pick_manifest(index: dict[str, Any], arch: str) -> str:
    for entry in index.get("manifests", []):
        wanted = entry.get("platform", {})
        if wanted.get("os") == "linux" and wanted.get("architecture") == arch:
            return entry["digest"]
    raise SupervisorError(f"the image has no linux/{arch} variant")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return f"sha256:{digest.hexdigest()}"


def extract_binary(layer: Path, target: Path) -> bool:
    with tarfile.open(layer, mode="r:*") as archive:
        for member in archive:
            if member.name in BINARY_PATHS and member.isfile():
                source = archive.extractfile(member)
                if source is None:
                    return False
                with source, target.open("wb") as out:
                    shutil.copyfileobj(source, out)
                target.chmod(0o755)
                return True
    return False


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Registry:
    def __init__(self, ref: ImageRef):
        self.ref = ref
        self.token: str | None = None
        self.opener = urllib.request.build_opener(_NoRedirect)

    def _authenticate(self) -> None:
        query = urllib.parse.urlencode({"scope": f"repository:{self.ref.repository}:pull"})
        with urllib.request.urlopen(
            f"https://{self.ref.registry}/token?{query}", timeout=HTTP_TIMEOUT
        ) as response:
            self.token = json.load(response).get("token")

    def open(self, path: str, accept: tuple[str, ...] = ()):
        if self.token is None:
            self._authenticate()
        url = f"https://{self.ref.registry}/v2/{self.ref.repository}/{path}"
        headers = {"Authorization": f"Bearer {self.token}"}
        if accept:
            headers["Accept"] = ", ".join(accept)
        for _ in range(5):
            try:
                return self.opener.open(
                    urllib.request.Request(url, headers=headers), timeout=HTTP_TIMEOUT
                )
            except urllib.error.HTTPError as exc:
                location = exc.headers.get("Location")
                if exc.code in (301, 302, 303, 307, 308) and location:
                    url = urllib.parse.urljoin(url, location)
                    if urllib.parse.urlparse(url).netloc != self.ref.registry:
                        headers = {}
                    continue
                raise SupervisorError(f"registry answered {exc.code} for {path}") from exc
            except urllib.error.URLError as exc:
                raise SupervisorError(f"registry unreachable: {exc.reason}") from exc
        raise SupervisorError("too many redirects from the registry")

    def json(self, path: str, accept: tuple[str, ...] = ()) -> tuple[dict[str, Any], str | None]:
        with self.open(path, accept) as response:
            return json.load(response), response.headers.get("Docker-Content-Digest")

    def resolve(self, arch: str) -> RemoteImage:
        top, top_digest = self.json(f"manifests/{self.ref.reference}", INDEX_TYPES + MANIFEST_TYPES)
        if top.get("mediaType") in INDEX_TYPES or "manifests" in top:
            digest = pick_manifest(top, arch)
            manifest, _ = self.json(f"manifests/{digest}", MANIFEST_TYPES)
        else:
            digest = top_digest or ""
            manifest = top
        config, _ = self.json(f"blobs/{manifest['config']['digest']}")
        labels = (config.get("config") or {}).get("Labels") or {}
        return RemoteImage(
            digest=digest,
            layers=[layer["digest"] for layer in manifest.get("layers", [])],
            revision=labels.get("org.opencontainers.image.revision"),
            created=labels.get("org.opencontainers.image.created") or config.get("created"),
            source=labels.get("org.opencontainers.image.source"),
        )

    def download(self, digest: str, target: Path) -> None:
        hasher = hashlib.sha256()
        with self.open(f"blobs/{digest}") as response, target.open("wb") as out:
            for chunk in iter(lambda: response.read(1 << 20), b""):
                hasher.update(chunk)
                out.write(chunk)
        if f"sha256:{hasher.hexdigest()}" != digest:
            raise SupervisorError(f"layer {digest} failed its checksum")


def binary_version(binary: Path) -> str:
    try:
        result = subprocess.run(
            [str(binary), "version"], capture_output=True, text=True, timeout=10, check=True
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise SupervisorError(f"the downloaded binary does not run: {exc}") from exc
    return result.stdout.strip().splitlines()[-1] if result.stdout.strip() else "inconnue"


@dataclass
class Supervisor:
    bundled: Path = BUNDLED_BINARY
    data_dir: Path = DATA_DIR
    image: str = IMAGE
    process: subprocess.Popen[bytes] | None = None
    started_at: float | None = None
    restarts: int = 0
    stopping: bool = False
    updating: bool = False
    latest: dict[str, Any] | None = None
    last_error: str | None = None
    lock: threading.RLock = field(default_factory=threading.RLock)

    @property
    def override(self) -> Path:
        return self.data_dir / "tritunnel"

    @property
    def state_file(self) -> Path:
        return self.data_dir / "state.json"

    def load_state(self) -> dict[str, Any]:
        try:
            return json.loads(self.state_file.read_text())
        except (OSError, ValueError):
            return {}

    def save_state(self, state: dict[str, Any]) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        temporary = self.state_file.with_suffix(".tmp")
        temporary.write_text(json.dumps(state, indent=2))
        temporary.replace(self.state_file)

    def prepare(self) -> None:
        state = self.load_state()
        bundled_digest = sha256_file(self.bundled)
        if state.get("bundled_digest") != bundled_digest:
            self.override.unlink(missing_ok=True)
            state = {
                "bundled_digest": bundled_digest,
                "bundled_version": binary_version(self.bundled),
            }
            self.save_state(state)

    def active_binary(self) -> Path:
        return self.override if self.override.is_file() else self.bundled

    def start(self) -> None:
        with self.lock:
            binary = self.active_binary()
            self.process = subprocess.Popen([str(binary), "mcp"])
            self.started_at = time.time()

    def stop_child(self) -> None:
        with self.lock:
            process = self.process
            self.process = None
        if process is None or process.poll() is not None:
            return
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)

    def restart(self) -> None:
        with self.lock:
            self.stop_child()
            self.start()
        wait_for_port(MCP_LISTEN, timeout=15)

    def watch(self) -> None:
        delay = 1.0
        while not self.stopping:
            time.sleep(1)
            with self.lock:
                process = self.process
                if self.stopping or process is None:
                    continue
                if process.poll() is None:
                    if self.started_at and time.time() - self.started_at > 30:
                        delay = 1.0
                    continue
                self.restarts += 1
            time.sleep(delay)
            delay = min(delay * 2, 30.0)
            with self.lock:
                if self.process is process and not self.stopping:
                    self.start()

    def status(self) -> dict[str, Any]:
        state = self.load_state()
        has_override = self.override.is_file()
        installed = state.get("installed") if has_override else None
        process = self.process
        return {
            "version": (installed or {}).get("version") or state.get("bundled_version"),
            "source": "installed" if has_override else "bundled",
            "installed": installed,
            "bundled_version": state.get("bundled_version"),
            "image": self.image,
            "running": process is not None and process.poll() is None,
            "started_at": self.started_at,
            "restarts": self.restarts,
            "updating": self.updating,
            "latest": self.latest,
            "last_error": self.last_error,
        }

    @property
    def candidate(self) -> Path:
        return self.data_dir / "candidate"

    def fetch_candidate(self) -> dict[str, Any]:
        registry = Registry(parse_image(self.image))
        remote = registry.resolve(current_arch())
        state = self.load_state()
        cached = state.get("candidate") or {}
        if cached.get("digest") == remote.digest and self.candidate.is_file():
            return cached
        self.data_dir.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=self.data_dir) as scratch:
            workdir = Path(scratch)
            binary = workdir / "tritunnel"
            for index, digest in enumerate(reversed(remote.layers)):
                layer = workdir / f"layer-{index}"
                registry.download(digest, layer)
                found = extract_binary(layer, binary)
                layer.unlink()
                if found:
                    break
            else:
                raise SupervisorError("the image does not contain usr/local/bin/tritunnel")
            version = binary_version(binary)
            binary.replace(self.candidate)
        info = {
            "digest": remote.digest,
            "revision": remote.revision,
            "created": remote.created,
            "source": remote.source,
            "version": version,
            "sha256": sha256_file(self.candidate),
        }
        state = self.load_state()
        state["candidate"] = info
        self.save_state(state)
        return info

    def describe(self, candidate: dict[str, Any]) -> dict[str, Any]:
        return {
            **candidate,
            "checked_at": time.time(),
            "update_available": candidate["sha256"] != sha256_file(self.active_binary()),
        }

    def _begin(self) -> None:
        with self.lock:
            if self.updating:
                raise SupervisorError("an update is already running")
            self.updating = True

    def check(self) -> dict[str, Any]:
        self._begin()
        try:
            self.latest = self.describe(self.fetch_candidate())
            self.last_error = None
            return self.latest
        except SupervisorError as exc:
            self.last_error = str(exc)
            raise
        finally:
            self.updating = False

    def update(self) -> dict[str, Any]:
        self._begin()
        try:
            candidate = self.fetch_candidate()
            if self.describe(candidate)["update_available"]:
                temporary = self.override.with_suffix(".new")
                shutil.copyfile(self.candidate, temporary)
                temporary.chmod(0o755)
                temporary.replace(self.override)
                state = self.load_state()
                state["installed"] = {
                    "version": candidate["version"],
                    "digest": candidate["digest"],
                    "revision": candidate["revision"],
                    "created": candidate["created"],
                    "installed_at": time.time(),
                }
                self.save_state(state)
                self.restart()
            self.latest = self.describe(candidate)
            self.last_error = None
        except SupervisorError as exc:
            self.last_error = str(exc)
            raise
        finally:
            self.updating = False
        return self.status()

    def reset(self) -> dict[str, Any]:
        with self.lock:
            if self.updating:
                raise SupervisorError("an update is running")
            self.override.unlink(missing_ok=True)
            state = self.load_state()
            state.pop("installed", None)
            self.save_state(state)
            self.latest = None
            self.restart()
        return self.status()


def split_listen(listen: str) -> tuple[str, int]:
    host, _, port = listen.rpartition(":")
    return host or "0.0.0.0", int(port)


def wait_for_port(listen: str, timeout: float) -> None:
    host, port = split_listen(listen)
    target = "127.0.0.1" if host in ("0.0.0.0", "", "::") else host
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with socket.create_connection((target, port), timeout=1):
                return
        except OSError:
            time.sleep(0.3)
    raise SupervisorError(f"tritunnel did not start listening on {listen}")


def make_handler(supervisor: Supervisor, token: str) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def _send(self, status: int, payload: dict[str, Any]) -> None:
            body = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _authorized(self) -> bool:
            supplied = self.headers.get("Authorization", "")
            return hmac.compare_digest(supplied.encode(), f"Bearer {token}".encode())

        def _dispatch(self, routes: dict[str, Any]) -> None:
            if not self._authorized():
                self._send(401, {"error": "unauthorized"})
                return
            action = routes.get(self.path)
            if action is None:
                self._send(404, {"error": "not found"})
                return
            try:
                self._send(200, action())
            except SupervisorError as exc:
                self._send(502, {"error": str(exc)})

        def do_GET(self) -> None:
            self._dispatch({"/status": supervisor.status})

        def do_POST(self) -> None:
            self._dispatch(
                {
                    "/check": supervisor.check,
                    "/update": supervisor.update,
                    "/reset": supervisor.reset,
                }
            )

    return Handler


def main() -> None:
    token = os.environ.get("TRITUNNEL_MCP_TOKEN", "")
    supervisor = Supervisor()
    supervisor.prepare()
    supervisor.start()
    threading.Thread(target=supervisor.watch, daemon=True).start()

    server: ThreadingHTTPServer | None = None
    if token:
        server = ThreadingHTTPServer(split_listen(CONTROL_LISTEN), make_handler(supervisor, token))
        threading.Thread(target=server.serve_forever, daemon=True).start()

    stopped = threading.Event()

    def shutdown(*_: object) -> None:
        supervisor.stopping = True
        stopped.set()

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    stopped.wait()
    if server is not None:
        server.shutdown()
    supervisor.stop_child()


if __name__ == "__main__":
    main()
