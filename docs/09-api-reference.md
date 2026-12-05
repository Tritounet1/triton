# HTTP API

The API (`server.py`, routes in `src/triton/api/` - one router module per tag, see [Architecture](01-architecture.md)) is usable directly - `curl`, a script, another client - without going through the desktop app or the CLI. That's literally what the desktop app itself does: everything goes through this same API.

## Interactive documentation

Once the server is running (`uv run python3 server.py`, listening on `127.0.0.1:8000`):

- **`/docs`** - Scalar API reference, routes grouped by tag (the `OPENAPI_TAGS` list in `src/triton/api/app.py`), with each request/response schema and a way to call a route straight from the browser.
- **`/redoc`** - a read-only alternative, different layout.
- **`/openapi.json`** - the raw schema, useful for generating a client in another language.
- Visiting `/` (the root) redirects automatically to `/docs`.

## Things to know before calling it directly

- **`POST /chat` streams its response (Server-Sent Events)**, not plain JSON - each `event: ...\ndata: ...` in the stream corresponds to a piece of the reply (`session`, `title`, `info`, `token`, `confirmation_required`, `tool_call`, `error`, `done`), and every event's data carries the `session_id`. The events come from the shared agent loop (`triton.llm.agent_loop`); `src/triton/api/chat.py` maps each one to its SSE event.
- **A reply runs in the background, not in the request.** `POST /chat` starts the turn in its own thread (`src/triton/api/turns.py`) and only subscribes to it: closing the tab, a laptop going to sleep or a dropped connection no longer stops the reply, which is saved when it ends. Each event carries an SSE `id` (1, 2, 3…), a final `end` event closes the turn, and a `ping` event is sent every 15 seconds of silence. `GET /chat/turns/{session_id}/stream?after=N` replays a turn from the event after `N` (`404` once the turn is forgotten, 15 minutes after it ends); `GET /chat/turns/{session_id}` summarizes it (user message, start and end time, `running`) or answers `null`, and `GET /chat/turns` lists the running ones. A second message while a reply is running answers `409`. `POST /chat/cancel` stops the turn at its next event. A tool confirmation waits up to 30 minutes for an answer.
- Every other route responds with normal JSON.
- **No authentication** - the API only listens on `127.0.0.1` (localhost), built for local personal use, not for being exposed on a network.
- **`session_id` is optional** on the first `POST /chat` call (a conversation is created automatically) but has to be reused afterward to continue the same conversation - the API never "guesses" the last active conversation, unlike the CLI.
- A tool call that isn't read-only triggers a `confirmation_required` event in the stream and **blocks the reply for up to 5 minutes** waiting on `POST /chat/confirm` with the received `confirmation_id` - a script calling `/chat` needs to be ready to handle that (or avoid write tools by pre-approving them through a conversation that already clicked "always allow").

## Minimal example (`curl`)

```bash
# new conversation, first message
curl -N -X POST http://127.0.0.1:8000/chat \
  -H "Content-Type: application/json" \
  -d '{"message": "hello"}'
# -> the SSE stream includes a "session" event with the session_id to reuse
```

## Where a route lives

| Tag | Module |
| --- | --- |
| Chat | `api/chat.py` |
| Images | `api/images.py` |
| Sessions | `api/sessions.py`, `api/snapshots.py` (restore points) |
| Memory | `api/memory.py` |
| Search | `api/search.py` |
| Projects, Deployment | `api/projects.py` |
| Subagents, Orchestrator | `api/agents.py` |
| Background Tasks | `api/background_tasks.py` |
| MCP | `api/mcp.py` |
| Scheduled Tasks | `api/scheduled_tasks.py` (the poll loop is `api/scheduler.py`) |
| Settings | `api/settings.py` |
| Backup | `api/backup.py` |
| Models | `api/models.py` |
| Logs | `api/logs.py` |
| Health (incl. web `/auth/*`) | `api/auth.py` |

A new route goes in the router of its tag; a new tag also needs an `OPENAPI_TAGS` entry (`tests/test_openapi.py` enforces both).

See `/docs` for the full list and each route's detail - this page doesn't duplicate what the reference already shows, it just calls out the pitfalls specific to this API (streaming, blocking confirmation) that an OpenAPI schema can't express on its own.
