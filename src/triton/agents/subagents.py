"""Background sub-agents: a focused, read-only agentic loop dispatched by
the primary model to run independently in a background thread, so the main
conversation isn't blocked waiting for it. A first step toward multi-agent:
the sub-agent's own reasoning and tool calls stay isolated from the primary
conversation's context, only its final result comes back (fetched via the
check_subagent tool, or shown live in the desktop app's sidebar panel).

Its local file tools (read_file/list_files/grep/glob) go through
enforce_project_sandbox exactly like a normal conversation's own tool
calls do - scoped to whatever project the dispatching conversation is
scoped to, or blocked outright if it isn't scoped to one at all. Without
this a subagent could read anywhere on disk regardless of the parent
conversation's own project scope, since it otherwise runs with no
oversight (no per-call confirmation, unlike a normal conversation).

triton.tools imports this module (tools/background.py) to register the
dispatch_subagent/check_subagent tools, so this module must not import
triton.tools at module load time (that would be circular) - the one place
it needs the tool registry (_run, to build the sub-agent's restricted
toolset) imports it locally instead, deferred until the background thread
actually runs.
"""

import json
import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from typing import TYPE_CHECKING, Literal

from openai.types.chat import (
    ChatCompletionMessageParam,
)

from triton.llm.api import call_chat
from triton.llm.chat_loop import to_tool_call_params
from triton.llm.pricing import estimate_cost
from triton.remote_workspaces import (
    RemoteWorkspaceConfig,
    RemoteWorkspaceError,
    invoke_remote_workspace_tool,
    load_remote_workspace_config,
    normalize_remote_workspace_args,
)
from triton.storage.logs import log_event
from triton.storage.projects import Project
from triton.tools._shared import SANDBOXED_PATH_ARGS, enforce_project_sandbox

if TYPE_CHECKING:
    from triton.tools import Tool

Workspace = tuple[RemoteWorkspaceConfig, str]


def resolve_workspace(project: Project | None) -> Workspace | None:
    """(config, workspace_id) for a remote project, or None for a local
    one/no project - shared by tools/background.py's dispatch_subagent
    and orchestrator.py's _run/_resume_one, which each need to know the
    same thing about whatever project their own run is scoped to."""
    if project is None or not project.folder_path.startswith("workspace://"):
        return None
    config = load_remote_workspace_config()
    if config is None:
        return None
    return (config, project.folder_path.removeprefix("workspace://"))


SUBAGENT_MAX_ITERATIONS = 8

# read-only tools only: a sub-agent can research but never modify anything
# or touch shared mutable state (e.g. todo_write's global list)
SUBAGENT_TOOL_NAMES = {
    "read_file",
    "list_files",
    "grep",
    "glob",
    "fetch_url",
    "web_search",
    "git_status",
    "git_diff",
    "git_log",
    "git_branch",
}

SUBAGENT_SYSTEM_PROMPT = (
    "You are a focused, read-only research sub-agent, dispatched by a "
    "primary assistant to investigate a specific question in the "
    "background. You cannot modify any files or run commands, only read, "
    "search, and browse the web - and your local file tools (read_file, "
    "list_files, grep, glob) only work at all if the conversation that "
    "dispatched you has a project selected, scoped to that project's "
    "folder the same way its own tools are; with no project they'll just "
    "return an error, so rely on web_search/fetch_url instead when that "
    "happens. If web_search fails or returns nothing "
    "useful, don't compensate by guessing or fabricating URLs to fetch - "
    "most guesses 404 and waste your remaining turns. Report what you did "
    "find (even if partial) and note the limitation instead of endlessly "
    "retrying. Answer concisely with your findings once you're done; this "
    "answer is the only part of your work the primary assistant and the "
    "user will see."
)

# a check_subagent call on a still-running task less than this many seconds
# after the previous check gets told to stop polling instead of a plain
# "still running": without this, an impatient model calls check_subagent in
# a tight loop, burning its own iteration budget and cluttering the chat
# with near-identical "still waiting..." messages
MIN_CHECK_INTERVAL_SECONDS = 10.0
_last_checked: dict[str, float] = {}

TaskStatus = Literal["running", "done", "error"]


@dataclass
class SubagentTask:
    id: str
    task: str
    status: TaskStatus = "running"
    result: str | None = None
    created_at: str = field(default_factory=lambda: datetime.now().isoformat(timespec="seconds"))


TASKS: dict[str, SubagentTask] = {}


def invoke_agent_tool(
    tool: "Tool | None",
    name: str,
    args: dict[str, object],
    project: Project | None,
    workspace: Workspace | None,
    before_execute: Callable[[], object] | None = None,
    session_id: str | None = None,
) -> str:
    """Shared by this module's own _run and orchestrator.py's _run_subtask:
    both dispatch a background agentic loop's tool calls the same way, and
    both need the same local-vs-remote-workspace routing (see the module
    docstring and remote_workspaces.py). `before_execute`, called only once
    a call is confirmed allowed and about to actually run, is how
    orchestrator.py's write-capable "code" role still gets its snapshot
    safety net taken at the right moment either way."""
    if workspace is not None and (name == "edit_file" or name in SANDBOXED_PATH_ARGS):
        config, workspace_id = workspace
        try:
            args = normalize_remote_workspace_args(workspace_id, name, args)
        except RemoteWorkspaceError as exc:
            return f"error: {exc}"
        sandbox_error = enforce_project_sandbox(name, args, project, remote_workspace=True)
        if sandbox_error is not None:
            return sandbox_error
        if tool is None:
            return f"unknown tool: {name}"
        if before_execute is not None:
            before_execute()
        try:
            return invoke_remote_workspace_tool(config, workspace_id, name, args)
        except RemoteWorkspaceError as exc:
            return f"error: {exc}"
    sandbox_error = enforce_project_sandbox(
        name, args, project, trusted=tool is not None and tool.trusted
    )
    if sandbox_error is not None:
        return sandbox_error
    if tool is None:
        return f"unknown tool: {name}"
    if before_execute is not None:
        before_execute()
    try:
        if tool.session_aware:
            return tool.fn(session_id=session_id, **args)
        return tool.fn(**args)
    except TypeError as e:
        return f"error: invalid arguments for {name} ({e})"


def _run(
    task_entry: SubagentTask,
    project: Project | None,
    workspace: Workspace | None = None,
    session_id: str | None = None,
) -> None:
    from triton.tools import TOOLS_REGISTRY

    registry: dict[str, Tool] = {
        name: TOOLS_REGISTRY[name] for name in SUBAGENT_TOOL_NAMES if name in TOOLS_REGISTRY
    }
    schema = [tool.schema for tool in registry.values()]

    messages: list[ChatCompletionMessageParam] = [
        {"role": "system", "content": SUBAGENT_SYSTEM_PROMPT},
        {"role": "user", "content": task_entry.task},
    ]

    try:
        for _ in range(SUBAGENT_MAX_ITERATIONS):
            reply = call_chat(messages, tools=schema)
            log_event(
                type="subagent_model_call",
                subagent_id=task_entry.id,
                model=reply.model,
                prompt_tokens=reply.prompt_tokens,
                completion_tokens=reply.completion_tokens,
                total_tokens=reply.total_tokens,
                tool_calls=len(reply.tool_calls),
                cost_usd=estimate_cost(reply.model, reply.prompt_tokens, reply.completion_tokens),
                project_id=project.id if project else None,
            )

            if not reply.tool_calls:
                if reply.content is None and reply.finish_reason == "length":
                    # cut off before producing anything usable (see
                    # llm/agent_loop.py's run_agent_loop for the full story) -
                    # recoverable, nudge it and let the loop retry rather
                    # than reporting a hollow "no text" result.
                    messages.append(
                        {
                            "role": "user",
                            "content": "Your last response was cut off by the output "
                            "length limit before it produced any content. Continue, "
                            "more concisely if needed.",
                        }
                    )
                    continue
                task_entry.result = reply.content or "(the sub-agent returned no text)"
                task_entry.status = "done"
                return

            messages.append(
                {
                    "role": "assistant",
                    "content": reply.content,
                    "tool_calls": to_tool_call_params(reply.tool_calls),
                }
            )

            for tool_call in reply.tool_calls:
                if tool_call.type != "function":
                    continue
                name = tool_call.function.name
                try:
                    args = json.loads(tool_call.function.arguments)
                except json.JSONDecodeError:
                    result = f"error: invalid arguments ({tool_call.function.arguments})"
                    args = {}
                else:
                    result = invoke_agent_tool(
                        registry.get(name), name, args, project, workspace, session_id=session_id
                    )

                log_event(
                    type="subagent_tool_call",
                    subagent_id=task_entry.id,
                    tool=name,
                    args=args,
                    result_preview=result[:300],
                    result_chars=len(result),
                )
                messages.append({"role": "tool", "tool_call_id": tool_call.id, "content": result})

        # ran out of iterations without a plain-text conclusion: force one
        # more call with no tools, so partial research (searches/fetches
        # that did succeed) gets synthesized into an answer instead of
        # silently discarded
        messages.append(
            {
                "role": "user",
                "content": "You're out of research turns. Answer now with your best "
                "understanding based on everything gathered above, noting any gaps "
                "or unconfirmed points.",
            }
        )
        final = call_chat(messages)
        log_event(
            type="subagent_model_call",
            subagent_id=task_entry.id,
            model=final.model,
            prompt_tokens=final.prompt_tokens,
            completion_tokens=final.completion_tokens,
            total_tokens=final.total_tokens,
            tool_calls=0,
            cost_usd=estimate_cost(final.model, final.prompt_tokens, final.completion_tokens),
            project_id=project.id if project else None,
        )
        task_entry.result = final.content or (
            f"(sub-agent stopped after {SUBAGENT_MAX_ITERATIONS} iterations without concluding)"
        )
        task_entry.status = "done"
    except Exception as e:
        task_entry.status = "error"
        task_entry.result = f"{type(e).__name__}: {e}"


def dispatch(
    task: str,
    project: Project | None = None,
    workspace: Workspace | None = None,
    session_id: str | None = None,
) -> str:
    """Starts a sub-agent in a background thread and returns immediately,
    without waiting for it to finish. `project` (the dispatching
    conversation's own project, if any - see tools/background.py's
    dispatch_subagent) scopes the sub-agent's own file tools the same way
    - see the module docstring. `workspace` (config, workspace_id), if the
    project is a remote one, routes those same file tools through the
    isolated workspace runner instead of the local filesystem."""
    task_entry = SubagentTask(id=uuid.uuid4().hex[:8], task=task)
    TASKS[task_entry.id] = task_entry
    threading.Thread(
        target=_run, args=(task_entry, project, workspace, session_id), daemon=True
    ).start()
    return (
        f"Sub-agent dispatched (id={task_entry.id}), running in the background. "
        "Continue with other work; call check_subagent with this id later to "
        "see if it's done."
    )


def check(task_id: str) -> str:
    task_entry = TASKS.get(task_id)
    if task_entry is None:
        return f"error: no sub-agent with id {task_id}"

    if task_entry.status != "running":
        _last_checked.pop(task_id, None)
        return f"{task_entry.status}: {task_entry.result}"

    now = time.monotonic()
    last = _last_checked.get(task_id)
    _last_checked[task_id] = now
    if last is not None and now - last < MIN_CHECK_INTERVAL_SECONDS:
        return (
            "still running - you just checked this recently, there's nothing new "
            "to report yet. Stop polling now: tell the user it's still in progress "
            "and end your turn, or continue other work first. Check again in a "
            "later response instead of calling this again immediately."
        )
    return f"still running (dispatched {task_entry.created_at})"


def list_tasks() -> list[SubagentTask]:
    return sorted(TASKS.values(), key=lambda t: t.created_at, reverse=True)
