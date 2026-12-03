import datetime
import json
import os
import re
import tempfile
import uuid
from pathlib import Path
from typing import cast

from openai.types.chat import ChatCompletionMessageParam

from triton.paths import ROOT_DIR

SESSIONS_DIR = ROOT_DIR / "sessions"
SESSION_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$")


def validate_session_id(session_id: str) -> str:
    """Reject path-like IDs before they are used in any session filename."""
    if not SESSION_ID_PATTERN.fullmatch(session_id):
        raise ValueError("invalid session id")
    return session_id


def _atomic_write_text(path: Path, content: str) -> None:
    """Durably replace a data file without ever exposing a partial JSON file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    temporary = Path(temporary_name)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    except Exception:
        temporary.unlink(missing_ok=True)
        raise


def list_session_ids() -> list[str]:
    """Every session id that actually has a session.json - not a sidecar
    like <id>.permissions.json, which also glob-matches "*.json" but
    whose stem (<id>.permissions) fails validate_session_id (it has a
    dot in it). The one place every caller that wants to enumerate
    sessions should go through, so a sidecar file can never be mistaken
    for a session id again."""
    if not SESSIONS_DIR.exists():
        return []
    return sorted(
        p.stem for p in SESSIONS_DIR.glob("*.json") if SESSION_ID_PATTERN.fullmatch(p.stem)
    )


def latest_session_path() -> Path | None:
    """Returns the most recent session file, if one exists."""
    ids = list_session_ids()
    return session_path(ids[-1]) if ids else None


def new_session_path() -> Path:
    """Creates a session id based on the date, to allow one day handling
    multiple separate conversations rather than a single global memory."""
    SESSIONS_DIR.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.datetime.now().strftime("%Y-%m-%d_%H%M%S")
    # The old second-resolution ID could collide when two tabs created a
    # conversation concurrently. Keep the readable date prefix, add a
    # random suffix, and never derive a filesystem path from user input.
    session_id = f"{timestamp}-{uuid.uuid4().hex[:10]}"
    return session_path(session_id)


def load_session(path: Path) -> list[ChatCompletionMessageParam]:
    return cast(list[ChatCompletionMessageParam], json.loads(path.read_text()))


def save_session(path: Path, messages: list[ChatCompletionMessageParam]) -> None:
    _atomic_write_text(path, json.dumps(messages, ensure_ascii=False, indent=2))


def title_path(session_id: str) -> Path:
    return SESSIONS_DIR / f"{validate_session_id(session_id)}.title.txt"


def load_title(session_id: str) -> str | None:
    """Title chosen by the user or generated on the first message. Stored
    separately from the history (its own file): it stays a client-side
    display detail, never sent back to the model, and doesn't touch the
    session.json format that the CLI also reads/writes."""
    path = title_path(session_id)
    if not path.exists():
        return None
    return path.read_text().strip() or None


def save_title(session_id: str, title: str) -> None:
    SESSIONS_DIR.mkdir(parents=True, exist_ok=True)
    title_path(session_id).write_text(title.strip())


def permissions_path(session_id: str) -> Path:
    return SESSIONS_DIR / f"{validate_session_id(session_id)}.permissions.json"


def load_always_allowed(session_id: str) -> set[str]:
    """Tools the user chose to allow without reconfirmation, for THIS
    conversation only (the "always allow" button on the confirmation
    prompt). Stored separately from the history, like the title: a new
    conversation starts with a clean confirmation state."""
    path = permissions_path(session_id)
    if not path.exists():
        return set()
    return set(json.loads(path.read_text()))


def allow_always(session_id: str, tool_name: str) -> None:
    names = load_always_allowed(session_id)
    names.add(tool_name)
    SESSIONS_DIR.mkdir(parents=True, exist_ok=True)
    permissions_path(session_id).write_text(json.dumps(sorted(names), ensure_ascii=False, indent=2))


def project_path(session_id: str) -> Path:
    return SESSIONS_DIR / f"{validate_session_id(session_id)}.project.txt"


def load_session_project(session_id: str) -> str | None:
    """Id of the project this conversation belongs to, if any. Stored
    separately from the history, like the title and permissions: a
    conversation started outside a project has no such file."""
    path = project_path(session_id)
    if not path.exists():
        return None
    return path.read_text().strip() or None


def save_session_project(session_id: str, project_id: str) -> None:
    SESSIONS_DIR.mkdir(parents=True, exist_ok=True)
    project_path(session_id).write_text(project_id.strip())


def clear_session_project(session_id: str) -> None:
    project_path(session_id).unlink(missing_ok=True)


def pinned_path(session_id: str) -> Path:
    return SESSIONS_DIR / f"{validate_session_id(session_id)}.pinned"


def is_pinned(session_id: str) -> bool:
    """A conversation is pinned purely by this marker file's presence - no
    content to read, like a boolean flag stored as a filesystem fact
    rather than a line inside it."""
    return pinned_path(session_id).exists()


def set_pinned(session_id: str, pinned: bool) -> None:
    if pinned:
        SESSIONS_DIR.mkdir(parents=True, exist_ok=True)
        pinned_path(session_id).touch()
    else:
        pinned_path(session_id).unlink(missing_ok=True)


def yolo_path(session_id: str) -> Path:
    return SESSIONS_DIR / f"{validate_session_id(session_id)}.yolo"


def is_yolo_enabled(session_id: str) -> bool:
    """The /yolo command's own state (see api/sessions.py's POST
    /sessions/{id}/yolo): while on, run_agent_loop skips the
    confirmation prompt for every non-read-only tool call in THIS
    conversation only, the same way an individual tool already skipped
    with "always allow" does (load_always_allowed). Doesn't touch
    enforce_project_sandbox at all - a project-less conversation, a path
    outside the project, ROOT_DIR... all stay blocked exactly as before,
    this only ever removes the confirmation step itself. Same
    marker-file-presence convention as is_pinned."""
    return yolo_path(session_id).exists()


def set_yolo_enabled(session_id: str, enabled: bool) -> None:
    if enabled:
        SESSIONS_DIR.mkdir(parents=True, exist_ok=True)
        yolo_path(session_id).touch()
    else:
        yolo_path(session_id).unlink(missing_ok=True)


def model_path(session_id: str) -> Path:
    return SESSIONS_DIR / f"{validate_session_id(session_id)}.model.txt"


def load_session_model(session_id: str) -> str | None:
    """Model override for THIS conversation only (set via the /model
    command - see api/sessions.py's PUT /sessions/{id}/model), taking priority
    over the global default (settings.json) for every turn in this
    session. Stored separately from the history, like the title/project:
    a conversation with no override has no such file."""
    path = model_path(session_id)
    if not path.exists():
        return None
    return path.read_text().strip() or None


def save_session_model(session_id: str, model: str) -> None:
    SESSIONS_DIR.mkdir(parents=True, exist_ok=True)
    model_path(session_id).write_text(model.strip())


def clear_session_model(session_id: str) -> None:
    model_path(session_id).unlink(missing_ok=True)


def memory_path(session_id: str) -> Path:
    return SESSIONS_DIR / f"{validate_session_id(session_id)}.memory.md"


def load_session_memory(session_id: str) -> str:
    """Facts remembered (via the remember tool) in THIS conversation only -
    only used for a conversation with no project, where there's no wider
    scope to share them with (see storage/projects.py's project-scoped
    equivalent, and storage/memory.py's third, global tier)."""
    path = memory_path(session_id)
    if not path.exists():
        return ""
    return path.read_text().strip()


def append_session_memory(session_id: str, note: str) -> None:
    SESSIONS_DIR.mkdir(parents=True, exist_ok=True)
    with memory_path(session_id).open("a", encoding="utf-8") as f:
        f.write(f"- {note.strip()}\n")


def set_session_memory(session_id: str, content: str) -> None:
    """Overwrites the whole file - the memory browser's save action (see
    api/memory.py's PUT /sessions/{id}/memory), letting the user edit/delete
    notes by hand instead of only ever appending one at a time."""
    SESSIONS_DIR.mkdir(parents=True, exist_ok=True)
    memory_path(session_id).write_text(content)


def session_path(session_id: str) -> Path:
    return SESSIONS_DIR / f"{validate_session_id(session_id)}.json"


def delete_session(session_id: str) -> bool:
    """Deletes a conversation (history + title + permissions + project
    link + pin + model override + yolo mode + memory). Returns False if
    it didn't exist."""
    path = session_path(session_id)
    if not path.exists():
        return False
    path.unlink()
    title_path(session_id).unlink(missing_ok=True)
    permissions_path(session_id).unlink(missing_ok=True)
    pinned_path(session_id).unlink(missing_ok=True)
    model_path(session_id).unlink(missing_ok=True)
    yolo_path(session_id).unlink(missing_ok=True)
    memory_path(session_id).unlink(missing_ok=True)
    clear_session_project(session_id)
    return True
