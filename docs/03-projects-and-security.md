# Projects and security

## What a "project" is here

A project (`storage/projects.py`) is just `{id, name, folder_path}` - a name and a local folder on the machine. Creating a project (`POST /projects`) only records this mapping; it doesn't copy or modify anything on disk.

A conversation can be linked to a project (`storage/sessions.py`'s `project_path`/`load_session_project`) - either from the moment it's created (starting a conversation "inside" a project), or never. That link has three direct consequences:

1. **Sandboxing**: every file operation is confined to the project's folder.
2. **System prompt**: the model is told the folder path and the constraint.
3. **Memory**: the conversation shares the project's memory instead of having its own (see [Memory](04-memory.md)).

## Per-folder sandboxing

`enforce_project_sandbox` (`tools/_shared.py`) runs before every tool call, for every conversation linked to a project. It:

- Checks that each "path" argument of a tool (`path`, `directory`, `source`/`destination` for `move_file`, `paths` for `git_commit`...) resolves inside the project's folder, including for a relative path or an attempt to escape via `../`.
- Auto-fills an omitted `directory` argument with the project's folder, for the tools it applies to (`list_files`, `grep`, `glob`, `git_status`, `git_diff`, `git_commit`, `run_shell`, `run_tests`, `start_background_task`) - without this, an omitted argument would default to the *harness's* own folder, not the project's.
- Returns an explicit error to the model if a path escapes the folder (`error: this conversation is scoped to the project folder...`), without ever running the operation.

This list is explicitly maintained in `SANDBOXED_PATH_ARGS` (`tools/_shared.py`) - a new tool with a path argument has to be added there by hand to be covered.

### MCP tools

MCP tool schemas aren't known ahead of time, so they get their own rules:

- Every MCP-sourced tool is registered as mutating (`read_only=False`), whatever `readOnlyHint` the server advertises, so each call goes through the confirmation flow unless the user already approved that tool ("always") or `/yolo` is active. `add_mcp_server`, which spawns an arbitrary command, is mutating too.
- When the conversation is scoped to a local project, the call's arguments are inspected recursively. A string is treated as a path when its key suggests one (`path`, `file`, `filename`, `dir`, `directory`, `folder`, `root`, `cwd`, `target`, `source`, `destination`, `uri`... including `snake_case`/`camelCase` compounds such as `targetPath`) or when its single-line value looks like one (absolute, starts with `~`, contains `../`, or is a `file://` URI). Each such path must resolve inside the project folder and outside the harness's own directory, otherwise the call is refused with the same error as the built-in tools. Non-`file://` URIs (`https://...`) are left alone.
- With no project scoped, MCP tools stay available (many are pure network tools) but still need confirmation. In a remote workspace the path check is skipped, since the tool runs inside that workspace's container.

### Known limitations

The MCP argument check is heuristic: a server that takes a path under an unrelated key with a relative value (no `../`) is resolved against the project and therefore allowed. On macOS, `run_shell` and background tasks run under a Seatbelt profile and on Linux under bubblewrap when available (see below); Windows retains only the path/working-directory checks. Network access is not sandboxed.

## The write-tool safety net (snapshots)

A model can write, modify, or delete files with no human review step in between - especially the multi-agent `code` role, which has *no* confirmation at all. The safety net (`tools/snapshot.py`) addresses this: before a conversation's very first write into a project, the folder's state is captured automatically.

**Mechanism, depending on whether the folder is a git repo:**

- **Git folder**: a commit is built by hand (`git add -A` into a throwaway scratch index, `git write-tree`, `git commit-tree`), never touching the repo's real index or working tree. The resulting commit is "orphaned" (not attached to any branch), kept alive by a dedicated ref (`refs/triton/snapshots/<session_id>`) so git's garbage collector never sweeps it. It's invisible in a normal `git log` (needs `git log --all`, or targeting the ref directly).
- **Non-git folder**: Triton stores a manifest and the content needed to restore changed files in its internal snapshot storage; ignored build/dependency directories are excluded.

One restore point is created per write turn. Each point is finalized after the turn, so the history can restore either its state before or after that turn.

**Restore** (`POST /sessions/{id}/snapshot/restore`, the "Restore" button in the file panel, or the `/undo` command):
- Git: `git checkout <snapshot> -- .` (restores/overwrites files present in the snapshot) then `git clean -fd` (removes files created since, respecting `.gitignore`) then `git reset` (unstages, so the resulting state matches exactly what it was before).
- Non-git: only the files tracked by the selected internal snapshot are restored; the project is not blindly emptied.

Always behind an explicit UI confirmation - never triggered automatically.

## `run_shell`: what's isolated, what isn't

Before the fix, `run_shell`/`run_tests` received no `cwd` at all: the command ran in the *server's* own folder (the harness itself), not the project's - a real bug, not just a security concern (a command like `ls` listed the wrong folder). Fixed by adding a `directory` argument to both tools and routing it through the same `enforce_project_sandbox` as everything else.

On macOS, Seatbelt also blocks writes outside the project even when a command contains `cd ..`; the same protection is reused by background tasks.

On Linux, `run_shell`, `run_tests`, `run_code` and background tasks are wrapped with bubblewrap (`bwrap`) when it is on `PATH` and can create namespaces (checked once with a probe run). The wrapper mirrors the macOS profile:

- the whole filesystem is bound read-only (`--ro-bind / /`), with `/dev` and `/proc` provided;
- the requested working directory (inside the project) and the same temp/cache dirs as macOS (`tempfile.gettempdir()`, `~/.npm`, `~/.cache`) are bound read-write;
- the credential stores denied on macOS (`~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.docker` via an empty tmpfs; `~/.netrc`, `~/.git-credentials` by binding `/dev/null` over them, which makes reads fail) and the harness data paths (`sessions`, `logs`, `settings.json`, `.env`, `mcp_servers.json`...) are hidden;
- the network namespace is shared, so network access keeps working;
- the process starts in the requested directory (`--chdir`).

When `bwrap` is missing, or cannot run unprivileged (the usual case in a default Docker container, including the web workspace runner image, which doesn't ship it), the tools fall back to the previous behavior and log a one-time warning. On Windows the same warning is logged, and the working-directory check is not a complete shell sandbox.
