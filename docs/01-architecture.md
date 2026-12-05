# Architecture

## Three entry points, one shared core

```
main.py            server.py                app-desktop/
(CLI, terminal)     (HTTP/SSE API)            (Tauri + React)
      \                  |                        |
       \                 |                        |
        \-------- src/triton/ ----------- talks to server.py over HTTP
             (shared logic)
```

- **`main.py`** - interactive CLI (`prompt_toolkit` + `rich`). Runs the shared agentic loop (`triton.llm.agent_loop`) directly, no network involved, and renders its events in the terminal. The session can be bound to a saved project, which scopes the filesystem and shell tools exactly like the API does.
- **`server.py`** - the HTTP entry point, deliberately thin: it builds the FastAPI app with `triton.api.app.create_app()` and runs it with uvicorn (`uv run server.py`, `uvicorn server:app`, the PyInstaller sidecar and the Docker image all start from here). The routes themselves live in `src/triton/api/`. Everything the desktop app does goes through this API. `POST /chat` streams its response (Server-Sent Events), everything else is plain JSON. Interactive docs at `/docs` (see [HTTP API](09-api-reference.md)).
- **`app-desktop/`** - Tauri app (a light native shell + webview) with a React UI. Talks exclusively to `server.py` over HTTP (`http://127.0.0.1:8000`), never directly to the model.

Both clients (CLI and desktop) share all business logic through `src/triton/`, avoiding duplication of the agentic loop, sandboxing, or cost calculation.

## `src/triton/` layout

```
src/triton/
├── llm/            # model calls, streaming loop, history compression, cost
│   ├── api.py          call_chat / stream_chat (OpenRouter calls, with/without streaming)
│   ├── chat_loop.py     build_system_message, timed_stream_chat, compress_history_if_needed
│   ├── agent_loop.py    run_agent_loop / execute_tool_call: the agentic loop shared by the API and the CLI
│   ├── model_roles.py   which model handles which multi-agent role
│   └── pricing.py       estimate_cost (cost computed from the OpenRouter catalog)
├── api/            # the FastAPI app behind server.py - see below
├── agents/         # multi-agent
│   ├── orchestrator.py  planning + dispatch + synthesis (/multi-agents)
│   └── subagents.py     background research sub-agents (dispatch_subagent)
├── tools/          # everything the model can call - see 02-chat-and-tools.md
├── storage/        # persistence: sessions, projects, settings, logs, memory, snapshots
├── mcp_client.py   # connection to external MCP servers
├── background_tasks.py  # long-running processes started by the model
├── logs_summary.py # command-line summary of the logs (standalone script, not the API)
└── paths.py        # computes ROOT_DIR (repo root in dev, an app-data folder in a frozen build)
```

## `src/triton/api/` layout

```
src/triton/api/
├── app.py          create_app(): FastAPI instance, lifespan (MCP connect, orchestrator resume,
│                   snapshot purge / remote workspace sweep, scheduler thread), the auth /
│                   profile / request-size middleware, session + CORS middleware, router order
├── state.py        process-wide mutable state: deployment profile, web auth/runtime config,
│                   login rate limiter, remote workspace config, local API token, pending
│                   tool confirmations, cancelled sessions
├── deps.py         helpers shared by routers: session path validation, project access per
│                   profile, resolve_session, conversation titles
├── tool_runtime.py ServerToolRuntime: the API's tool routing (profile filtering, remote
│                   workspaces, remote MCP tools, snapshots) for the agent loop
├── scheduler.py    the scheduled-task poll loop started from the lifespan
├── chat.py         Chat: POST /chat (maps agent-loop events to SSE), /chat/confirm, /chat/cancel
├── turns.py        background turns: a reply keeps running when the client disconnects,
│                   and a client can resume it from its last event
├── images.py       Images
├── sessions.py     Sessions: history, title, pin, yolo, model, cost, export, compact, search
├── snapshots.py    Sessions: restore points (list, diff, file, restore)
├── memory.py       Memory
├── search.py       Search
├── projects.py     Projects + Deployment capabilities
├── agents.py       Subagents + Orchestrator
├── background_tasks.py  Background Tasks
├── mcp.py          MCP
├── scheduled_tasks.py   Scheduled Tasks (CRUD)
├── settings.py     Settings
├── backup.py       Backup
├── models.py       Models (/models/compare, OpenRouter catalogs)
├── logs.py         Logs
├── auth.py         Health: /health and the web profile's /auth/* routes
└── web.py          / and /docs, plus the web profile's static-file fallback (registered last)
```

Each module exposes an `APIRouter` named `router`, grouped by OpenAPI tag; `create_app()` includes them in a fixed order (the catch-all static route has to come last). Code that needs the deployment profile or another piece of shared state reads it from `triton.api.state` at call time (`state.DEPLOYMENT_PROFILE`), so tests patch it there.

A dependency rule worth keeping in mind (and one that was an actual source of friction in this project - see `agents/subagents.py`'s history): `storage/` never depends on `tools/` or `agents/`, and `llm/` no longer depends on `tools/` since memory moved to a three-tier system. This avoids an import cycle between `tools/background.py` (which imports `agents/subagents.py` to register its tools) and everything else.

## The agentic loop (the harness's core)

The loop exists once, in `src/triton/llm/agent_loop.py`, and both clients run it. `run_agent_loop` is a plain generator: it yields typed events (`TextDelta`, `Info`, `ModelCallStarted`, `ModelReplied`, `ConfirmationRequired`, `ToolCallFinished`, `LoopError`, `Done`) and knows nothing about HTTP or terminals. What differs between clients is passed in:

- a **`ToolRuntime`** - which tool schemas the model sees, how a tool name resolves, how arguments are prepared (remote workspace paths), whether a tool is unavailable in this deployment profile, how a tool is invoked, and how write snapshots are taken. The API uses `ServerToolRuntime` (`api/tool_runtime.py`), the CLI `CliToolRuntime` (`main.py`).
- a **`Confirmer`** - how a non-read-only tool call gets approved. The API registers a pending confirmation and waits up to 5 minutes for `POST /chat/confirm`; the CLI asks in the terminal (`y` / `a` / `n`).
- callbacks for **persistence** (save the session at the end of the turn), **compression** (the CLI wraps it in a spinner), **cancellation** (`POST /chat/cancel`), the per-request model override and `force_yolo` (scheduled tasks).

`execute_tool_call` is the single place where a tool call is checked: argument parsing, `enforce_project_sandbox` (which includes the non-bypassable hard denylist), the profile availability check, the approval policy (read-only, "always allow" for this conversation, `/yolo`, `force_yolo`) and the confirmation itself. `api/chat.py`'s `run_chat_stream` adds the API-only preamble (session event, API key and monthly budget checks, title generation) and turns each event into the SSE event the desktop app expects; `main.py` renders the same events with `rich`.

`agents/subagents.py` and `agents/orchestrator.py` keep their own, simpler loops: they are unattended (no confirmation step, a fixed read-only or write toolset), use non-streaming `call_chat`, log their own event types and end with a forced synthesis call. They share the sandbox the same way, though: every tool call goes through `subagents.invoke_agent_tool`, which calls `enforce_project_sandbox`.

The principle, whichever client runs it:

1. The user's message is appended to the history.
2. The model is called with the full history plus the list of available tools (`TOOLS`, built dynamically in `src/triton/tools/__init__.py`).
3. If the model replies with plain text: it's streamed to the client, the turn ends.
4. If the model replies with one or more tool calls:
   - Each call is validated (`enforce_project_sandbox`: the hard denylist, then the project folder boundary).
   - If the tool mutates something (`read_only=False`) and hasn't already been approved for this conversation, the client receives a `confirmation_required` event and the loop **waits** (up to 5 minutes) for the user's response.
   - The tool runs (`invoke_tool`), its result is appended to the history as a `tool` message.
   - Back to step 2 (the model sees the result and continues), up to `MAX_ITERATIONS` or until it replies with plain text. The loop also stops after `MAX_CONSECUTIVE_TOOL_ERRORS` failed tool calls in a row, and nudges the model again after an empty reply, up to `MAX_CONSECUTIVE_EMPTY_REPLIES` times.

This loop - "the model can ask to act, it gets handed back control with the result" - does all the work. Nothing more sophisticated happens "under the hood".

## Automatic history compression

A long conversation eventually outgrows a useful context window. `compress_history_if_needed` (`chat_loop.py`) tracks the history's size (a rough approximation: 1 token ≈ 4 characters) and, past `MAX_CONTEXT_CHARS`, summarizes the oldest turns into a single system message via a dedicated model call - always keeping the last `KEEP_RECENT_TURNS` turns intact. Attachments (images/PDFs) in summarized turns are replaced with just a filename in the summary, never resent as base64 (this was a real bug fixed along the way: a summarization call that was resending ~900k tokens of encoded images).
