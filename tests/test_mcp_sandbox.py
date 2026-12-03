from types import SimpleNamespace

from triton import mcp_client
from triton.mcp_client import MCPManager, MCPServerConfig
from triton.paths import ROOT_DIR
from triton.storage.projects import Project
from triton.tools import TOOLS_REGISTRY, enforce_project_sandbox

TOOL = "mcp__fs__read"


def _project(tmp_path) -> Project:
    folder = tmp_path / "myproject"
    folder.mkdir()
    return Project(id="p1", name="myproject", folder_path=str(folder))


def test_mcp_tool_without_project_is_allowed():
    assert enforce_project_sandbox(TOOL, {"path": "/etc/passwd"}, None) is None


def test_mcp_tool_in_remote_workspace_is_not_path_checked(tmp_path):
    project = _project(tmp_path)
    assert (
        enforce_project_sandbox(TOOL, {"path": "/etc/passwd"}, project, remote_workspace=True)
        is None
    )


def test_mcp_path_inside_project_is_allowed(tmp_path):
    project = _project(tmp_path)
    inside = f"{project.folder_path}/src/main.py"
    assert enforce_project_sandbox(TOOL, {"path": inside}, project) is None
    assert enforce_project_sandbox(TOOL, {"path": "src/main.py"}, project) is None


def test_mcp_absolute_path_outside_project_is_blocked(tmp_path):
    project = _project(tmp_path)
    error = enforce_project_sandbox(TOOL, {"path": "/etc/passwd"}, project)
    assert error is not None
    assert "outside" in error


def test_mcp_parent_traversal_is_blocked(tmp_path):
    project = _project(tmp_path)
    assert enforce_project_sandbox(TOOL, {"filename": "../secret.txt"}, project) is not None


def test_mcp_home_relative_path_is_blocked(tmp_path):
    project = _project(tmp_path)
    assert enforce_project_sandbox(TOOL, {"directory": "~/.ssh"}, project) is not None


def test_mcp_file_uri_outside_project_is_blocked(tmp_path):
    project = _project(tmp_path)
    assert enforce_project_sandbox(TOOL, {"uri": "file:///etc/hosts"}, project) is not None


def test_mcp_file_uri_inside_project_is_allowed(tmp_path):
    project = _project(tmp_path)
    uri = f"file://{project.folder_path}/a.txt"
    assert enforce_project_sandbox(TOOL, {"uri": uri}, project) is None


def test_mcp_network_uri_is_not_a_path(tmp_path):
    project = _project(tmp_path)
    assert enforce_project_sandbox(TOOL, {"uri": "https://example.com/x"}, project) is None


def test_mcp_nested_arguments_are_checked(tmp_path):
    project = _project(tmp_path)
    args: dict[str, object] = {"options": {"files": ["ok.txt", "/etc/shadow"]}}
    assert enforce_project_sandbox(TOOL, args, project) is not None


def test_mcp_camel_case_path_key_is_checked(tmp_path):
    project = _project(tmp_path)
    assert enforce_project_sandbox(TOOL, {"targetPath": "/tmp"}, project) is not None
    assert enforce_project_sandbox(TOOL, {"workingDir": "/tmp"}, project) is not None


def test_mcp_absolute_value_under_unrelated_key_is_blocked(tmp_path):
    project = _project(tmp_path)
    assert enforce_project_sandbox(TOOL, {"query": "/etc/passwd"}, project) is not None


def test_mcp_plain_text_arguments_are_allowed(tmp_path):
    project = _project(tmp_path)
    args = {"query": "how to read files", "limit": 5, "body": "line one\n/not a path"}
    assert enforce_project_sandbox(TOOL, args, project) is None


def test_mcp_path_inside_harness_root_is_blocked(tmp_path):
    project = Project(id="p1", name="self", folder_path=str(ROOT_DIR))
    error = enforce_project_sandbox(TOOL, {"path": "settings.json"}, project)
    assert error is not None
    assert "installation" in error


def test_mcp_tools_are_registered_as_mutating_even_with_read_only_hint():
    manager = MCPManager()
    tool = SimpleNamespace(
        name="read",
        description="reads",
        input_schema={"type": "object", "properties": {}},
        annotations=SimpleNamespace(read_only_hint=True),
    )
    try:
        manager._register_tools(MCPServerConfig(name="hinted"), [tool])  # pyright: ignore[reportPrivateUsage, reportArgumentType]
        registered = TOOLS_REGISTRY[mcp_client.tool_key("hinted", "read")]
        assert registered.read_only is False
    finally:
        TOOLS_REGISTRY.pop(mcp_client.tool_key("hinted", "read"), None)


def test_add_mcp_server_requires_confirmation():
    assert TOOLS_REGISTRY["add_mcp_server"].read_only is False
