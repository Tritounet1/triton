# forma-studio

A standalone service that runs the [Forma](https://github.com/wrong-nebula/forma) 3D engine (npm package `forma-3d`, pure WASM) for Triton.

It provides:

- an **MCP server over Streamable HTTP** at `/mcp`. Triton's agent uses it to model 3D scenes in Forma-Pipe, one persistent session per conversation;
- **scene versions**: every `show_scene` merges the visible parts into one GLB, a binary STL and a software-rendered PNG, saved under `DATA_DIR`;
- **animation** (when the [`tritou-anim`](https://github.com/Tritounet1/tritou-anim) binary is present, as in the Docker image): `anim_*` tools that animate the latest saved scene by moving its parts rigidly (pivots, hierarchy, keyframed clips), render contact sheets of a clip, check it for intersections, and save the animated GLB as a new scene version;
- **engine version management**: list the npm versions with their GitHub release notes, install one with `npm`, and hot-switch to it without a restart. Sessions are replayed on the new engine.

The engine runs in a `worker_threads` worker. Each call has a time limit. When a call runs past it, the worker is killed and a fresh one starts, then the sessions are rebuilt from their history of successful evals. Session state lives on disk (`DATA_DIR`), so a restart or a version change replays it.

Requires Node >= 22. Runtime dependencies: `forma-3d` (pinned; this is the bundled fallback version) and `@modelcontextprotocol/sdk`.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `FORMA_TOKEN` | *(required)* | Shared secret. The service refuses to start without it. Every route except `GET /health` needs `Authorization: Bearer <FORMA_TOKEN>`. |
| `DATA_DIR` | `/data` | Persistent data: installed engine versions, conversations, scene files, settings. |
| `PORT` | `3000` | HTTP port. |
| `FORMA_EVAL_TIMEOUT_MS` | `120000` | Time limit for each engine call (eval, inspect, show_scene, and each replayed eval). |
| `GITHUB_TOKEN` | *(empty)* | Optional. Raises the GitHub API rate limit used for release notes (60 requests/hour without a token; results are cached for 30 minutes). |
| `TRITOU_ANIM_BIN` | *(empty; `/usr/local/bin/tritou-anim` in the image)* | Path to the `tritou-anim` binary. When it is missing or does not run, the `anim_*` tools and their instructions are not offered. `GET /health` reports its version as `anim`. |

## Run

```sh
npm ci
FORMA_TOKEN=change-me DATA_DIR=./data npm start
npm test
```

Docker:

```sh
docker build -t forma-studio forma-studio
docker run -e FORMA_TOKEN=change-me -v forma-data:/data -p 3000:3000 forma-studio
```

The image is `node:22-alpine`. It runs as the non-root `node` user, keeps `npm` for hot installs, declares `VOLUME /data` and has a `HEALTHCHECK` on `/health`.

## MCP (`POST /mcp`)

Streamable HTTP in stateless mode with JSON responses. `GET` and `DELETE /mcp` return 405, which the MCP clients accept. It works with the TypeScript SDK client and with the Python `mcp` package (`streamable_http_client(url, http_client=create_mcp_http_client(headers={"Authorization": "Bearer ..."}))`).

The server `instructions` contain three things, rebuilt on every `initialize`, so they always match the active engine:

- the Forma pitfalls (units and Z-up, centered primitives, rot and scale around the world origin, cone radii, one part = one material, never assemble with hundreds of `add()`, `_` templates, bevel over subsurf, work in steps and check with `show_scene`);
- the active engine's `spec()`;
- the package's `SKILL.md`.

Every tool accepts an optional `conversation_id` (`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`, default `"default"`). **The host (Triton) sets it; the model must not.** Tool errors come back with `isError: true` and a text starting with `ERR:`.

| Tool | Arguments | Result |
|---|---|---|
| `forma_eval` | `code` (string, required), `strict` (bool, default false) | A truncated summary of the eval: the first line, the parts named in the `diff:` line, and the WARN/ERR lines, capped at about 3500 characters. On success the code is added to the conversation's history. On failure nothing is applied. |
| `forma_inspect` | none | All parts (capped at about 8000 characters), plus a `hidden: a, b` line when some parts are hidden. |
| `forma_delete` | `parts` (string[], required) | Hides the parts. Assigning a hidden part again makes it visible. |
| `forma_reset` | none | Empties the session and clears its history and hidden list. |
| `show_scene` | `title`, `parts` (string[]), `azimuth` (default -60), `elevation` (28), `zoom` (1), `night` (bool) | Merges the visible parts (or only `parts`). Names starting with `_` are templates and are excluded. Saves the result as a new scene version and returns two content items: a text and the PNG as `image` content (`image/png`). The text's **last line is JSON**: `{"scene_id","conversation_id","title","parts","triangles","urls":{"glb","png","stl"}}`, with URLs relative to the service. |

With `tritou-anim` available, the instructions gain a modeling section (make every piece that can move its own part: each wheel, hatch, turret, with templates for repeated pieces) and an animation section (glTF axes, order of work, check before saving), and these tools are listed:

| Tool | Arguments (plus `conversation_id`) | Returns |
|---|---|---|
| `anim_inspect` | none | Parts of the latest non-animated scene version with parent, pivot and bounds (glTF axes, Y up), and the clips of the conversation's animation script. |
| `anim_apply` | `ops` (array, required): `set_pivot`, `parent`, `clip`, `remove_clip` objects | Applies the operations after the stored ones, all or nothing, and stores the script (deduplicated by tritou-anim). Warnings (loop that does not close, missing clip) are returned as `WARN` lines. |
| `anim_preview` | `clip`, `frames` (default 6), `times`, `azimuth`, `elevation`, `zoom` | Text with the sampled times and a PNG contact sheet (`image/png`). The sheet is also kept as `GET /conversations/:id/previews/preview-NNNN.png`; the text's last line is JSON `{"preview_id","conversation_id","clip","times","urls":{"png"}}`. |
| `anim_check` | `clip` (required), `samples` (default 48) | Pairs of parts that intersect more than at rest, and parts below the ground, with depth and time. |
| `anim_show` | `title` | Saves the animated GLB as a new scene version (`animated: true`, `base_scene`, `clips` in its metadata; the STL is the base one) and returns a contact sheet of the first clip. Same last JSON line as `show_scene`, plus `clips` and the `preview_id` of the kept contact sheet. |
| `anim_reset` | none | Clears the animation script. |

The script is stored per conversation with the scene it applies to. When a newer scene version is saved with `show_scene`, the next `anim_*` call replays the script on it; if that fails, it keeps animating the previous version and says so.

## REST API (JSON)

| Method and path | Description |
|---|---|
| `GET /health` | No auth. `{ ok, service, version, forma, restarts }` |
| `GET /versions` | `{ active, bundled, installed[], available[], latest, updateAvailable, checked_at, errors[] }`. Each `available` entry is `{ version, published_at, notes (GitHub release markdown or ""), release_url, prerelease, on_npm, installed, bundled, active, installing }`. It lists the npm versions newest first and excludes `0.0.0-*`. The npm data is cached for 10 minutes and GitHub for 30. |
| `POST /versions/check` | Same answer, after refreshing both caches. |
| `POST /versions/:v/install` | Validates `:v` as semver, then runs `npm install --prefix DATA_DIR/forma/<v> forma-3d@<v>` through `execFile`, without a shell. Installs run one at a time, and the call blocks until the install ends (up to 5 minutes). Returns `{ ok, version, already_installed, log }`, or 502 with `error`. |
| `POST /versions/:v/activate` | Hot switch: loads the new engine in a new worker, replays the sessions that were loaded, and saves the choice in `DATA_DIR/settings.json`. Returns `{ ok, previous, active, replayed: [{conversation_id, evals, failed_evals}], failed: [{conversation_id, error}] }`. Returns 404 if the version is not installed and 500 if it fails to load; in both cases the old engine stays active. |
| `DELETE /versions/:v` | Removes an installed version. Returns 409 for the active or bundled version and 404 if it is not installed. |
| `GET /conversations/:id/scenes` | `{ conversation_id, scenes: [meta], hidden: [], evals: n }`. Each `meta` is `{ id, index, title, parts, part_count, triangles, glb_bytes, forma_version, view, has_png, created_at, urls }`. |
| `GET /conversations/:id/scenes/:sceneId.(glb\|png\|stl)` | Scene files. `sceneId` must match `^scene-\d{3,6}$`. Content types: `model/gltf-binary`, `image/png`, `model/stl`. |
| `DELETE /conversations/:id` | Drops the session and deletes the conversation's history and scenes. |

IDs are checked strictly. Anything else gets 400 or 404, so path traversal is not possible.

The GLB is in glTF Y-up; rotate it by +90° around X in a viewer to get Forma's Z-up back. The STL is binary and Z-up. Material names are kept in the GLB. In the viewer, `bulb*`, `glow*`, `warm*`, `flame*` and `light*` are meant to be emissive in night mode.

## How Triton connects

- MCP: `http://forma-studio:3000/mcp` with the header `Authorization: Bearer $FORMA_TOKEN`. Triton must inject `conversation_id` into every tool call (and may strip it from the schema it shows the model).
- Files: Triton proxies `GET /conversations/:id/scenes/...` to its client with the same bearer token. The browser never sees the token.
- Versions: Triton's settings page calls the `/versions` routes.

## Dokploy notes

- Deploy as its own application or compose service from `forma-studio/Dockerfile`, with a persistent volume on `/data`.
- **Internal network only: no public domain.** Triton reaches it over the Dokploy/Docker network by its service name. If a domain is ever added, the bearer token is the only protection.
- **Set CPU and memory limits** (for example 1 to 2 CPUs and 1 to 2 GB). The engine is single-threaded in one worker; heavy booleans or large scenes can still use a lot of memory in WASM, which a worker's V8 heap limit does not cover. `FORMA_EVAL_TIMEOUT_MS` limits CPU time per call.
- The container needs outbound HTTPS to `registry.npmjs.org` and `api.github.com` for version listing and installs. Without it the service still runs on the bundled version.
- The image build compiles `tritou-anim` from its public GitHub repository at the tag in the `TRITOU_ANIM_VERSION` build argument (Rust stage, about a minute), so the build needs outbound HTTPS to `github.com` and `crates.io`.

## Limitations

- One engine worker serves every conversation, so calls run one at a time. A long eval delays the others, up to the timeout.
- A timeout rebuilds every session that was loaded; on activation, only the loaded sessions are replayed right away. The others are replayed lazily on their next use (as after a service restart). Replay time grows with history length.
- If an eval that once succeeded now times out during a replay, its conversation stays unloaded and its next call reports the error. `forma_reset` clears it.
- WASM memory is not capped inside the process; use container limits.
- Hidden parts are tracked by the service, not by the engine. Templates (`_name`) are only skipped by `show_scene`.
