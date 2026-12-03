import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

import pytest

from triton.paths import ROOT_DIR
from triton.tools import process
from triton.tools.process import run_code, run_shell

_BWRAP_PATH = process._bwrap_path  # pyright: ignore[reportPrivateUsage]
_WARN_UNCONFINED = process._warn_unconfined  # pyright: ignore[reportPrivateUsage]


@pytest.fixture(autouse=True)
def _clear_caches():
    _BWRAP_PATH.cache_clear()
    _WARN_UNCONFINED.cache_clear()
    yield
    _BWRAP_PATH.cache_clear()
    _WARN_UNCONFINED.cache_clear()


def _pairs(argv: list[str], flag: str) -> list[tuple[str, ...]]:
    width = {"--bind": 2, "--bind-try": 2, "--ro-bind": 2, "--tmpfs": 1, "--chdir": 1}[flag]
    return [tuple(argv[i + 1 : i + 1 + width]) for i, a in enumerate(argv) if a == flag]


def test_bwrap_argv_binds_root_read_only_and_project_read_write(tmp_path, monkeypatch):
    monkeypatch.setattr(process.Path, "home", lambda: tmp_path / "home")
    project = tmp_path / "project"
    project.mkdir()

    argv = process._linux_sandbox_argv("/usr/bin/bwrap", project)  # pyright: ignore[reportPrivateUsage]

    assert argv[:8] == ["/usr/bin/bwrap", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc"]
    assert (str(project), str(project)) in _pairs(argv, "--bind")
    assert _pairs(argv, "--chdir") == [(str(project),)]
    assert "--unshare-net" not in argv
    assert "--unshare-all" not in argv


def test_bwrap_argv_allows_the_same_temp_and_cache_dirs_as_macos(tmp_path, monkeypatch):
    home = tmp_path / "home"
    monkeypatch.setattr(process.Path, "home", lambda: home)
    project = tmp_path / "project"
    project.mkdir()

    argv = process._linux_sandbox_argv("bwrap", project)  # pyright: ignore[reportPrivateUsage]
    binds = _pairs(argv, "--bind-try")

    tmp = str(Path(tempfile.gettempdir()).resolve())
    assert (tmp, tmp) in binds
    assert (str(home / ".npm"), str(home / ".npm")) in binds
    assert (str(home / ".cache"), str(home / ".cache")) in binds


def test_bwrap_argv_hides_existing_credential_and_harness_paths(tmp_path, monkeypatch):
    home = tmp_path / "home"
    (home / ".ssh").mkdir(parents=True)
    (home / ".aws").mkdir()
    (home / ".netrc").write_text("machine x")
    (home / ".git-credentials").write_text("https://u:p@x")
    monkeypatch.setattr(process.Path, "home", lambda: home)
    harness = tmp_path / "harness"
    (harness / "sessions").mkdir(parents=True)
    (harness / "settings.json").write_text("{}")
    monkeypatch.setattr(process, "ROOT_DIR", harness)
    project = tmp_path / "project"
    project.mkdir()

    argv = process._linux_sandbox_argv("bwrap", project)  # pyright: ignore[reportPrivateUsage]
    tmpfs = _pairs(argv, "--tmpfs")
    hidden_files = [dst for src, dst in _pairs(argv, "--ro-bind") if src == "/dev/null"]

    assert (str(home / ".ssh"),) in tmpfs
    assert (str(home / ".aws"),) in tmpfs
    assert (str(harness / "sessions"),) in tmpfs
    assert (str(home / ".gnupg"),) not in tmpfs
    assert str(home / ".netrc") in hidden_files
    assert str(home / ".git-credentials") in hidden_files
    assert str(harness / "settings.json") in hidden_files
    assert argv.index("--bind") < argv.index("--tmpfs")


def test_sandbox_prefix_uses_bwrap_on_linux_when_available(tmp_path, monkeypatch):
    monkeypatch.setattr(process.sys, "platform", "linux")
    monkeypatch.setattr(process.shutil, "which", lambda name: "/usr/bin/bwrap")
    monkeypatch.setattr(
        process.subprocess,
        "run",
        lambda *a, **k: subprocess.CompletedProcess(a[0], 0),
    )

    prefix = process._sandbox_prefix(tmp_path)  # pyright: ignore[reportPrivateUsage]

    assert prefix is not None
    assert prefix[0] == "/usr/bin/bwrap"


def test_sandbox_prefix_falls_back_without_bwrap_and_warns_once(tmp_path, monkeypatch, caplog):
    monkeypatch.setattr(process.sys, "platform", "linux")
    monkeypatch.setattr(process.shutil, "which", lambda name: None)

    with caplog.at_level("WARNING", logger=process.__name__):
        assert process._sandbox_prefix(tmp_path) is None  # pyright: ignore[reportPrivateUsage]
        assert process._sandbox_prefix(tmp_path) is None  # pyright: ignore[reportPrivateUsage]

    assert len([r for r in caplog.records if "not OS-confined" in r.message]) == 1


def test_sandbox_prefix_falls_back_when_bwrap_cannot_create_namespaces(tmp_path, monkeypatch):
    monkeypatch.setattr(process.sys, "platform", "linux")
    monkeypatch.setattr(process.shutil, "which", lambda name: "/usr/bin/bwrap")
    monkeypatch.setattr(
        process.subprocess,
        "run",
        lambda *a, **k: subprocess.CompletedProcess(a[0], 1),
    )

    assert process._sandbox_prefix(tmp_path) is None  # pyright: ignore[reportPrivateUsage]


def test_sandbox_prefix_is_none_on_windows(tmp_path, monkeypatch):
    monkeypatch.setattr(process.sys, "platform", "win32")
    assert process._sandbox_prefix(tmp_path) is None  # pyright: ignore[reportPrivateUsage]


def test_run_confined_wraps_the_shell_command_with_bwrap(tmp_path, monkeypatch):
    monkeypatch.setattr(process.sys, "platform", "linux")
    monkeypatch.setattr(process, "_bwrap_path", lambda: "/usr/bin/bwrap")
    captured: dict[str, object] = {}

    def fake_run(argv, **kwargs):
        captured["argv"] = argv
        captured["kwargs"] = kwargs
        return subprocess.CompletedProcess(argv, 0, "", "")

    monkeypatch.setattr(process.subprocess, "run", fake_run)

    process._run_confined("cd .. && touch x", str(tmp_path), timeout=5)  # pyright: ignore[reportPrivateUsage]

    argv = captured["argv"]
    assert isinstance(argv, list)
    assert argv[0] == "/usr/bin/bwrap"
    assert argv[-3:] == ["/bin/sh", "-c", "cd .. && touch x"]
    assert "shell" not in captured["kwargs"]  # pyright: ignore[reportOperatorIssue]


def _working_bwrap() -> bool:
    if not sys.platform.startswith("linux"):
        return False
    _BWRAP_PATH.cache_clear()
    return _BWRAP_PATH() is not None


linux_bwrap_only = pytest.mark.skipif(
    not _working_bwrap(), reason="needs Linux with a working bubblewrap"
)


@linux_bwrap_only
def test_bwrap_blocks_writes_outside_the_project_and_keeps_inside_writable():
    with tempfile.TemporaryDirectory(dir=Path.home()) as d:
        outside = Path(d).resolve()
        project = outside / "project"
        project.mkdir()

        result = run_shell("echo hi > inside.txt && cat inside.txt", directory=str(project))
        run_shell("cd .. && touch escape.txt", directory=str(project))

        assert result == "hi"
        assert not (outside / "escape.txt").exists()


@linux_bwrap_only
def test_bwrap_keeps_working_directory_and_network_namespace(tmp_path):
    assert run_shell("pwd", directory=str(tmp_path)) == str(tmp_path.resolve())
    host_net = Path("/proc/self/ns/net").resolve()
    assert run_shell("readlink /proc/self/ns/net", directory=str(tmp_path)) == host_net.name


@linux_bwrap_only
def test_bwrap_hides_harness_settings(tmp_path):
    settings = ROOT_DIR / "settings.json"
    if not settings.is_file():
        pytest.skip("no harness settings.json to hide")
    content = settings.read_text().strip()
    if not content:
        pytest.skip("harness settings.json is empty")
    assert content not in run_shell(f"cat {settings}", directory=str(tmp_path))


@linux_bwrap_only
def test_bwrap_hides_ssh_dir_contents():
    ssh = Path.home() / ".ssh"
    created = not ssh.exists()
    ssh.mkdir(exist_ok=True)
    marker = ssh / f"triton-bwrap-test-{uuid.uuid4().hex}"
    marker.write_text("secret")
    try:
        with tempfile.TemporaryDirectory() as d:
            assert "secret" not in run_shell(f"cat {marker}", directory=d)
    finally:
        marker.unlink()
        if created:
            ssh.rmdir()


@linux_bwrap_only
def test_bwrap_confines_run_code(tmp_path):
    with tempfile.TemporaryDirectory(dir=Path.home()) as d:
        outside = Path(d).resolve()
        project = outside / "project"
        project.mkdir()
        target = outside / "escape.txt"

        run_code(f"open({str(target)!r}, 'w').write('x')", directory=str(project))

        assert not target.exists()


@linux_bwrap_only
def test_bwrap_confines_background_tasks():
    with tempfile.TemporaryDirectory(dir=Path.home()) as d:
        outside = Path(d).resolve()
        project = outside / "project"
        project.mkdir()
        log = project / "log.txt"
        with log.open("wb") as out:
            proc = process.start_confined_process(
                "touch ../escape.txt; touch inside.txt", str(project), out
            )
            proc.wait(timeout=10)

        assert (project / "inside.txt").exists()
        assert not (outside / "escape.txt").exists()
