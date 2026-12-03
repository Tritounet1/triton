from collections.abc import Generator

from openai.types.chat import (
    ChatCompletionMessageParam,
    ChatCompletionMessageToolCallUnion,
    ChatCompletionToolParam,
)
from prompt_toolkit import PromptSession
from prompt_toolkit.formatted_text import HTML
from rich.console import Console
from rich.live import Live
from rich.markdown import Markdown
from rich.panel import Panel
from rich.prompt import Prompt
from rich.text import Text

from triton import mcp_client
from triton.llm.agent_loop import (
    AgentEvent,
    ConfirmationDecision,
    Done,
    Info,
    LoopError,
    ModelCallStarted,
    ModelReplied,
    TextDelta,
    ToolCallFinished,
    execute_tool_call,
    run_agent_loop,
)
from triton.llm.chat_loop import build_system_message, compress_history_if_needed
from triton.storage.projects import Project, get_project, load_projects
from triton.storage.sessions import (
    latest_session_path,
    load_session,
    load_session_project,
    new_session_path,
    save_session,
    save_session_project,
)
from triton.tools import TOOLS, TOOLS_REGISTRY, Tool, invoke_tool

MAX_ARG_PREVIEW = 200


def format_args(args: dict[str, object]) -> str:
    """Renders a tool call's arguments for display, truncating any long
    string value (write_file's "content", run_shell's "command" with an
    embedded heredoc, edit_file's old_string/new_string...) to a short
    preview instead of dumping it in full."""
    parts: list[str] = []
    for k, v in args.items():
        if isinstance(v, str) and len(v) > MAX_ARG_PREVIEW:
            preview = v[:MAX_ARG_PREVIEW].replace("\n", " ")
            parts.append(f'{k}="{preview}..." ({len(v)} characters total)')
        else:
            parts.append(f"{k}={v!r}")
    return ", ".join(parts)


class CliToolRuntime:
    def __init__(self, project: Project | None, session_id: str) -> None:
        self._project = project
        self._session_id = session_id

    @property
    def project(self) -> Project | None:
        return self._project

    @property
    def remote_workspace(self) -> bool:
        return False

    def schemas(self) -> list[ChatCompletionToolParam]:
        return TOOLS

    def resolve(self, name: str) -> Tool | None:
        return TOOLS_REGISTRY.get(name)

    def prepare_args(self, name: str, args: dict[str, object]) -> dict[str, object]:
        return args

    def unavailable_reason(self, name: str) -> str | None:
        return None

    def invoke(self, tool: Tool, name: str, args: dict[str, object]) -> str:
        return invoke_tool(tool, name, args, self._session_id)

    def ensure_snapshot(self, turn_index: int) -> bool:
        return False

    def finalize_snapshot(self, turn_index: int) -> bool:
        return False


class _TerminalApproval:
    def __init__(self, console: Console, tool: str, args: dict[str, object]) -> None:
        self._console = console
        self._tool = tool
        self._args = args

    def wait(self) -> ConfirmationDecision:
        choice = Prompt.ask(
            f"[yellow]allow[/yellow] {self._tool}({format_args(self._args)})? "
            "(y: once, a: always for this conversation, n: deny)",
            console=self._console,
            choices=["y", "n", "a"],
            default="n",
        )
        return ConfirmationDecision(approved=choice in ("y", "a"), remember=choice == "a")


class TerminalConfirmer:
    def __init__(self, console: Console) -> None:
        self._console = console

    def request(
        self, confirmation_id: str, tool: str, args: dict[str, object]
    ) -> _TerminalApproval:
        return _TerminalApproval(self._console, tool, args)


class TerminalRenderer:
    def __init__(self, console: Console) -> None:
        self._console = console
        self._live: Live | None = None
        self._content_parts: list[str] = []

    def _reply_panel(self, subtitle: str | None = None) -> Panel:
        return Panel(
            Markdown("".join(self._content_parts)),
            title="Triton",
            title_align="left",
            subtitle=subtitle,
            subtitle_align="right",
            border_style="magenta",
        )

    def _stop_live(self) -> None:
        if self._live is not None:
            self._live.stop()
            self._live = None

    def render(self, event: AgentEvent) -> None:
        match event:
            case ModelCallStarted():
                self._content_parts = []
                self._live = Live(
                    Text("thinking...", style="dim"), console=self._console, refresh_per_second=12
                )
                self._live.start()
            case TextDelta(text=text):
                self._content_parts.append(text)
                if self._live is not None:
                    self._live.update(self._reply_panel())
            case ModelReplied(iteration=iteration, reply=reply):
                if self._live is not None:
                    if self._content_parts:
                        self._live.update(
                            self._reply_panel(
                                f"[dim]{reply.model} · {reply.total_tokens} tokens "
                                f"({reply.prompt_tokens} + {reply.completion_tokens})[/dim]"
                            )
                        )
                    else:
                        self._live.update(Text(""))
                self._stop_live()
                if reply.tool_calls:
                    self._console.print(
                        f"[dim]iteration {iteration}: {len(reply.tool_calls)} tool call(s)[/dim]"
                    )
            case ToolCallFinished(tool=tool, args=args, result=result):
                self._stop_live()
                self._console.print(
                    Panel(
                        result,
                        title=f"tool: {tool}({format_args(args)})",
                        title_align="left",
                        border_style="yellow",
                    )
                )
            case Info(message=message):
                self._stop_live()
                self._console.print(f"[dim]{message}[/dim]\n")
            case LoopError(message=message):
                self._stop_live()
                self._console.print(f"[red]{message}[/red]\n")
            case Done():
                self._stop_live()
                self._console.print()
            case _:
                self._stop_live()

    def close(self) -> None:
        self._stop_live()


def _drive[T](events: Generator[AgentEvent, None, T], renderer: TerminalRenderer) -> T:
    while True:
        try:
            event = next(events)
        except StopIteration as stop:
            return stop.value
        renderer.render(event)


def run_tool_calls(
    console: Console,
    session_id: str,
    tool_calls: list[ChatCompletionMessageToolCallUnion],
    project: Project | None,
) -> list[ChatCompletionMessageParam]:
    """Runs each tool call requested by the model through the shared agent
    loop's execute_tool_call (sandbox, approval and confirmation live
    there), displays the result, and returns the corresponding "tool"
    messages to append to the history. The "always allow" choice (a) is
    only remembered for this conversation (session_id): a new conversation
    starts with a clean confirmation state."""
    renderer = TerminalRenderer(console)
    runtime = CliToolRuntime(project, session_id)
    confirmer = TerminalConfirmer(console)
    tool_messages: list[ChatCompletionMessageParam] = []

    for tool_call in tool_calls:
        if tool_call.type != "function":
            continue
        outcome = _drive(
            execute_tool_call(
                tool_call,
                session_id=session_id,
                runtime=runtime,
                confirmer=confirmer,
                turn_index=0,
                model="",
            ),
            renderer,
        )
        tool_messages.append(
            {"role": "tool", "tool_call_id": tool_call.id, "content": outcome.result}
        )

    renderer.close()
    return tool_messages


def select_project_for_cli(console: Console, session_id: str) -> Project | None:
    """Returns the saved project bound to this CLI session, or lets the
    user select one before tools are enabled.

    Chat without a project remains useful, but every local filesystem and
    process tool is then rejected by ``enforce_project_sandbox``. This is
    deliberately not inferred from the CLI's current working directory: a
    directory must be an explicit, persisted project chosen by the user.
    """
    saved_project_id = load_session_project(session_id)
    if saved_project_id:
        saved_project = get_project(saved_project_id)
        if saved_project is not None:
            console.print(f"[dim]project: {saved_project.name} ({saved_project.folder_path})[/dim]")
            return saved_project
        console.print(
            "[yellow]the project previously linked to this session no longer exists.[/yellow]"
        )

    projects = load_projects()
    if not projects:
        console.print(
            "[yellow]no project is configured: local filesystem and shell tools are disabled. "
            "Create a project in the desktop app first.[/yellow]"
        )
        return None

    choices = [str(index) for index in range(1, len(projects) + 1)]
    for index, candidate in enumerate(projects, start=1):
        console.print(f"[dim]{index}. {candidate.name} — {candidate.folder_path}[/dim]")
    choice = Prompt.ask(
        "select a project for this session, or chat only",
        choices=[*choices, "n"],
        default="n",
        console=console,
    )
    if choice == "n":
        console.print(
            "[yellow]chat-only session: local filesystem and shell tools are disabled.[/yellow]"
        )
        return None

    project = projects[int(choice) - 1]
    save_session_project(session_id, project.id)
    console.print(f"[dim]project selected: {project.name} ({project.folder_path})[/dim]")
    return project


def compress_history(
    console: Console, messages: list[ChatCompletionMessageParam]
) -> tuple[list[ChatCompletionMessageParam], str | None]:
    """CLI wrapper: adds the spinner around compress_history_if_needed."""
    with console.status("[dim]compressing history...[/dim]", spinner="dots"):
        return compress_history_if_needed(messages)


def main():
    console = Console()
    session = PromptSession[str]()

    session_path = latest_session_path()
    messages: list[ChatCompletionMessageParam]
    if session_path:
        messages = load_session(session_path)
        console.print(f"[dim]session resumed: {session_path.name} ({len(messages)} messages)[/dim]")
    else:
        session_path = new_session_path()
        messages = [build_system_message(session_path.stem)]

    session_id = session_path.stem
    project = select_project_for_cli(console, session_id)

    console.rule("[bold cyan]Triton[/bold cyan]")

    mcp_configs = mcp_client.load_configs()
    if any(c.enabled for c in mcp_configs):
        with console.status("[dim]connecting to MCP servers...[/dim]", spinner="dots"):
            mcp_client.manager.connect_all_enabled()
        for status in mcp_client.manager.status():
            if not status["enabled"]:
                continue
            if status["connected"]:
                console.print(
                    f"[dim]MCP '{status['name']}' connected ({len(status['tools'])} tool(s))[/dim]"
                )
            else:
                console.print(f"[red]MCP '{status['name']}': {status['error']}[/red]")

    console.print("type 'exit' or 'quit' to quit\n", style="dim")

    runtime = CliToolRuntime(project, session_id)
    confirmer = TerminalConfirmer(console)

    while True:
        try:
            user_input = session.prompt(HTML("<ansigreen><b>You</b></ansigreen> › ")).strip()
        except (EOFError, KeyboardInterrupt):
            break

        if not user_input:
            continue
        if user_input.lower() in ("exit", "quit"):
            break

        messages.append({"role": "user", "content": user_input})

        renderer = TerminalRenderer(console)
        try:
            for event in run_agent_loop(
                messages,
                session_id=session_id,
                project_id=project.id if project else None,
                runtime=runtime,
                confirmer=confirmer,
                persist=lambda final_messages: save_session(session_path, final_messages),
                compress=lambda history: compress_history(console, history),
            ):
                renderer.render(event)
        finally:
            renderer.close()

    save_session(session_path, messages)
    console.print("[dim]see you soon[/dim]")


if __name__ == "__main__":
    main()
