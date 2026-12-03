from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from triton.api.deps import _active_project, _session_file_path
from triton.api.sessions import RememberRequest
from triton.storage.memory import append_global_memory, load_global_memory, set_global_memory
from triton.storage.projects import load_project_memory, set_project_memory
from triton.storage.sessions import load_session_memory, set_session_memory

router = APIRouter()


@router.post("/memory/global", tags=["Memory"])
def remember_globally(body: RememberRequest) -> dict[str, str]:
    """The /remember global command's backend - the only writer of
    memory_global.md (see storage/memory.py): the remember tool itself
    never writes here, only ever to the session/project tier."""
    append_global_memory(body.note)
    return {"result": f"remembered globally: {body.note.strip()}"}


class MemoryContent(BaseModel):
    content: str


# GET/PUT below power the memory browser (MemorySettings.tsx): unlike the
# POST endpoints above (and the remember tool itself), which only ever
# append one note, these read/overwrite the raw file - letting the user
# see and edit/delete what's been remembered instead of having to open
# memory_global.md/project_memory/*.md by hand.


@router.get("/memory/global", tags=["Memory"])
def get_global_memory() -> MemoryContent:
    return MemoryContent(content=load_global_memory())


@router.put("/memory/global", tags=["Memory"])
def put_global_memory(body: MemoryContent) -> MemoryContent:
    set_global_memory(body.content)
    return body


@router.get("/projects/{project_id}/memory", tags=["Memory"])
def get_project_memory(project_id: str) -> MemoryContent:
    if _active_project(project_id) is None:
        raise HTTPException(404, "project not found")
    return MemoryContent(content=load_project_memory(project_id))


@router.put("/projects/{project_id}/memory", tags=["Memory"])
def put_project_memory(project_id: str, body: MemoryContent) -> MemoryContent:
    if _active_project(project_id) is None:
        raise HTTPException(404, "project not found")
    set_project_memory(project_id, body.content)
    return body


@router.get("/sessions/{session_id}/memory", tags=["Memory"])
def get_session_memory(session_id: str) -> MemoryContent:
    if not _session_file_path(session_id).exists():
        raise HTTPException(404, "session not found")
    return MemoryContent(content=load_session_memory(session_id))


@router.put("/sessions/{session_id}/memory", tags=["Memory"])
def put_session_memory(session_id: str, body: MemoryContent) -> MemoryContent:
    if not _session_file_path(session_id).exists():
        raise HTTPException(404, "session not found")
    set_session_memory(session_id, body.content)
    return body
