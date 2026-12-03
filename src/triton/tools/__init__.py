"""Tools exposed to the model, split by category (this used to be one
~1000-line file). Every submodule builds its own REGISTRY of {name: Tool};
this file merges them into TOOLS_REGISTRY and TOOLS, so nothing outside
this package needs to know it's split up at all - `from triton.tools
import TOOLS_REGISTRY` (and everything else re-exported below) works
exactly as it did before.

- _shared.py    the Tool type, invoke_tool, and the project-folder sandbox
- filesystem.py read/write/edit/delete/move a file, list a directory
- search.py     grep, glob
- git.py        status/diff/commit
- process.py    run_shell, run_tests, run_code
- web.py        fetch_url, web_search
- memory.py     todo_write (in-process), remember (writes only - see
                 storage/sessions.py, storage/projects.py, storage/memory.py
                 for the three memory tiers it writes to and
                 llm/chat_loop.py's build_system_message for reading them back)
- background.py dispatch_subagent/check_subagent, start/stop/list
                 background tasks - thin wrappers, the real logic lives in
                 triton.agents.subagents / triton.background_tasks
- cards.py      show_map/show_link_preview - rich cards the desktop app
                 renders specially instead of a plain tool-call row
- mcp.py        add_mcp_server - thin wrapper around triton.mcp_client,
                 imported lazily inside the function body (see its own
                 module docstring for why)
- snapshot.py   the write-tool safety net (ensure_snapshot/restore_snapshot) -
                 not a tool category itself (registers nothing in
                 TOOLS_REGISTRY), called around write_file/edit_file/
                 delete_file/move_file from llm/agent_loop.py and orchestrator.py
"""

from openai.types.chat import ChatCompletionToolParam

from triton.tools import background, cards, filesystem, git, mcp, memory, process, search, web
from triton.tools._shared import (
    DEFAULTABLE_PATH_ARGS,
    SANDBOXED_PATH_ARGS,
    SESSION_AWARE_TOOLS,
    SKIP_DIR_NAMES,
    Tool,
    ToolResult,
    enforce_project_sandbox,
    invoke_tool,
    is_skipped,
    tool_result_images,
)
from triton.tools.snapshot import (
    SNAPSHOT_MAX_AGE_DAYS,
    WRITE_TOOL_NAMES,
    InvalidSnapshotPathError,
    RestoreError,
    SnapshotDiff,
    commit_diff_snapshot,
    commit_snapshot_file_content,
    diff_snapshot,
    discard_snapshot,
    discard_snapshots_for_project,
    ensure_snapshot,
    finalize_snapshot,
    purge_expired_snapshots,
    restore_snapshot,
    snapshot_file_content,
    validate_snapshot_relative_path,
)
from triton.tools.web import is_tavily_configured

__all__ = [
    "DEFAULTABLE_PATH_ARGS",
    "SANDBOXED_PATH_ARGS",
    "SESSION_AWARE_TOOLS",
    "SKIP_DIR_NAMES",
    "SNAPSHOT_MAX_AGE_DAYS",
    "TOOLS",
    "TOOLS_REGISTRY",
    "WRITE_TOOL_NAMES",
    "InvalidSnapshotPathError",
    "RestoreError",
    "SnapshotDiff",
    "Tool",
    "ToolResult",
    "commit_diff_snapshot",
    "commit_snapshot_file_content",
    "diff_snapshot",
    "discard_snapshot",
    "discard_snapshots_for_project",
    "enforce_project_sandbox",
    "ensure_snapshot",
    "finalize_snapshot",
    "invoke_tool",
    "is_skipped",
    "is_tavily_configured",
    "purge_expired_snapshots",
    "rebuild_tools_list",
    "restore_snapshot",
    "snapshot_file_content",
    "tool_result_images",
    "validate_snapshot_relative_path",
]

TOOLS_REGISTRY: dict[str, Tool] = {
    **filesystem.REGISTRY,
    **search.REGISTRY,
    **git.REGISTRY,
    **process.REGISTRY,
    **web.REGISTRY,
    **memory.REGISTRY,
    **background.REGISTRY,
    **mcp.REGISTRY,
    **cards.REGISTRY,
}

TOOLS: list[ChatCompletionToolParam] = [tool.schema for tool in TOOLS_REGISTRY.values()]


def rebuild_tools_list() -> None:
    """Recomputes TOOLS from TOOLS_REGISTRY, mutating the list in place
    (never reassigning): main.py and api/tool_runtime.py did `from triton.tools
    import TOOLS` and therefore hold a reference to this same list object,
    a reassignment wouldn't be seen by those modules. Called by
    mcp_client.py on every MCP server connect/disconnect, so remote tools
    appear/disappear without any change on the main.py/triton.api side."""
    TOOLS.clear()
    TOOLS.extend(tool.schema for tool in TOOLS_REGISTRY.values())
