from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from triton.api.deps import _active_project
from triton.llm.chat_loop import build_system_message
from triton.storage import scheduled_tasks
from triton.storage.sessions import new_session_path, save_session, save_session_project, save_title

router = APIRouter()


class ScheduledTaskCreate(BaseModel):
    prompt: str
    frequency: Literal["hourly", "daily", "weekly"]
    time_of_day: str = Field(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    project_id: str
    # 0=Monday..6=Sunday - required for "weekly", ignored otherwise
    day_of_week: int | None = Field(default=None, ge=0, le=6)


class ScheduledTaskToggle(BaseModel):
    enabled: bool


@router.get("/scheduled_tasks", tags=["Scheduled Tasks"])
def list_scheduled_tasks() -> list[scheduled_tasks.ScheduledTask]:
    return scheduled_tasks.load_tasks()


@router.post("/scheduled_tasks", tags=["Scheduled Tasks"])
def create_scheduled_task(body: ScheduledTaskCreate) -> scheduled_tasks.ScheduledTask:
    project = _active_project(body.project_id)
    if project is None:
        raise HTTPException(404, "project not found")
    if body.frequency == "weekly" and body.day_of_week is None:
        raise HTTPException(400, "day_of_week is required for a weekly task")
    if not body.prompt.strip():
        raise HTTPException(400, "prompt cannot be empty")

    # a dedicated session, created once here and reused for every future
    # occurrence (see storage/scheduled_tasks.py's own docstring) - its
    # history accumulates across runs the same way an ordinary
    # conversation's would.
    session_path = new_session_path()
    session_id = session_path.stem
    save_session(session_path, [build_system_message(session_id, project)])
    save_session_project(session_id, project.id)
    save_title(session_id, f"[Récurrent] {body.prompt.strip()[:60]}")

    return scheduled_tasks.create_task(
        prompt=body.prompt.strip(),
        frequency=body.frequency,
        time_of_day=body.time_of_day,
        project_id=body.project_id,
        session_id=session_id,
        day_of_week=body.day_of_week,
    )


@router.put("/scheduled_tasks/{task_id}", tags=["Scheduled Tasks"])
def toggle_scheduled_task(task_id: str, body: ScheduledTaskToggle) -> scheduled_tasks.ScheduledTask:
    task = scheduled_tasks.set_enabled(task_id, body.enabled)
    if task is None:
        raise HTTPException(404, "scheduled task not found")
    return task


@router.delete("/scheduled_tasks/{task_id}", tags=["Scheduled Tasks"])
def remove_scheduled_task(task_id: str) -> dict[str, bool]:
    """Only removes the schedule itself - its dedicated session (and
    whatever history it accumulated) is left alone, same as deleting a
    project only unlinks its conversations rather than erasing them."""
    if not scheduled_tasks.delete_task(task_id):
        raise HTTPException(404, "scheduled task not found")
    return {"ok": True}
