# Forma integration (web profile)

[Forma](https://github.com/wrong-nebula/forma) is a 3D modelling engine. Triton's web deployment runs it in a separate service, `forma-studio/` (contract in `forma-studio/README.md`), and lets the agent build scenes with it. The feature is off unless the deployment profile is `web` and both `FORMA_URL` and `FORMA_TOKEN` are set.

## How it is wired

- **Built-in MCP server.** At startup (`api/app.py`'s lifespan) Triton registers an MCP server named `forma` over Streamable HTTP at `$FORMA_URL/mcp` with `Authorization: Bearer $FORMA_TOKEN` (`triton/forma.py`, `mcp_client.MCPManager.register_builtin`). It is not stored in `mcp_servers.json`: `GET /mcp/servers` lists it with `"builtin": true`, and the MCP settings routes and the `add_mcp_server` tool refuse to add, edit, toggle or remove it. Its tools keep the usual naming: `mcp__forma__forma_eval`, `mcp__forma__show_scene`, ...
- **Trusted server.** A built-in server can be marked `trusted` (a generic flag on `MCPServerConfig`, copied onto each `Tool`). A trusted tool runs without the confirmation step and skips the heuristic MCP path check (`_enforce_mcp_sandbox`), since it only acts inside the forma service. Every other MCP server keeps confirmation and path checks. In the web profile, trusted tools run in the Triton process; other MCP tools still go through the workspace runner.
- **Conversation id.** `forma` declares `session_argument="conversation_id"`: the argument is removed from the schema the model sees, and every call gets `conversation_id` set to the Triton session id (sanitized to `^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`). Sub-agents and orchestrator subtasks pass their parent session id.
- **Instructions.** The `instructions` a trusted server returns on `initialize` (Forma's pitfalls, its language spec and `SKILL.md`) are appended to the system message on every model call while the server is connected. They are not persisted in the session, so they follow the active engine: activating another Forma version reconnects the server and reloads them.
- **Scene previews.** `show_scene` returns a PNG as MCP image content. MCP image content is now kept for every server (`ToolResult.images`). When the model accepts images (OpenRouter `architecture.input_modalities` contains `image`) and the setting `GET`/`PUT /settings/tool_previews` (`{"enabled": bool}`, on by default) is on, the PNG is appended as a user message with `"tool_preview": true` after the tool messages. Only the two most recent previews keep their pixels; older ones become a short text placeholder. Preview messages never count as user turns, and history compression replaces their images with a placeholder. Otherwise the image is dropped and the tool's text stays.
- **Reconnects.** HTTP MCP servers reconnect on their own: a lost connection is retried with backoff (2 s up to 60 s), and a tool call that fails on a dead connection reconnects and retries once.

## REST routes (behind the web login)

| Route | Behaviour |
|---|---|
| `GET /forma/status` | `{"enabled", "connected", "active_version"}`. Always available. |
| `GET /forma/versions`, `POST /forma/versions/check` | Proxied to forma-studio. |
| `POST /forma/versions/{v}/install` | Proxied, waits up to 5.5 minutes. `{v}` must be semver. |
| `POST /forma/versions/{v}/activate` | Proxied; on success the `forma` MCP server is reconnected so tools and instructions match the new engine. |
| `DELETE /forma/versions/{v}` | Proxied. |
| `GET /forma/sessions/{session_id}/scenes` | forma-studio's `GET /conversations/{id}/scenes`, with each scene's `urls` rewritten to `/forma/sessions/{session_id}/scenes/{scene_id}.{glb,png,stl}` (relative to the API base, prefixed with the ASGI `root_path` if any). |
| `GET /forma/sessions/{session_id}/scenes/{scene_id}.{glb,png,stl}` | Streams the file with `model/gltf-binary`, `image/png` or `model/stl` and a download filename. |

Upstream answers keep their status code and JSON body (`{"error": ...}` from forma-studio). When forma-studio is unreachable the route returns 502 with `detail`. When Forma is disabled, every `/forma/*` route except `/forma/status` returns 404. Deleting a Triton session also deletes its forma conversation (best effort, logged on failure).

## Configuration

| Variable | Meaning |
|---|---|
| `FORMA_URL` | Base URL of forma-studio, `http://forma:3000` in Docker Compose. |
| `FORMA_TOKEN` | Shared secret, same value as forma-studio's. |
| `FORMA_CALL_TIMEOUT_SECONDS` | Time limit for one Forma tool call (default 180, above forma-studio's 120 s eval limit). |

Deployment (Docker Compose and Dokploy) is described in [Web deployment](08-web-deployment.md#forma).
