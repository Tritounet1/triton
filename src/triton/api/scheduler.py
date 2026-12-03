import logging
import threading
from datetime import UTC, datetime
from typing import cast

from openai.types.chat import ChatCompletionMessageParam

from triton.api.chat import run_chat_stream
from triton.storage import scheduled_tasks
from triton.storage.sessions import load_session
from triton.storage.sessions import session_path as storage_session_path

# checked only while the backend happens to be running (no OS-level cron) -
# a few minutes' slack on when a task fires is an acceptable tradeoff for
# not needing a real scheduler process. See scheduled_tasks.py's docstring
# for the "no catch-up" design this poll loop relies on.
SCHEDULED_TASKS_POLL_INTERVAL_SECONDS = 60
SCHEDULED_TASKS_MAX_CONCURRENT = 2
_scheduler_stop_event = threading.Event()
_scheduled_task_slots = threading.BoundedSemaphore(SCHEDULED_TASKS_MAX_CONCURRENT)


def _run_scheduled_task(task: scheduled_tasks.ScheduledTask) -> None:
    """Resends a scheduled task's prompt into its own dedicated session
    (created once at setup - see POST /scheduled_tasks) and drains
    run_chat_stream to completion. force_yolo=True: nobody is watching to
    answer a confirmation prompt for an unattended run, so without it every
    write/run_shell call would just sit until the 300s timeout denies it."""
    try:
        session_path = storage_session_path(task.session_id)
    except ValueError:
        logging.getLogger("uvicorn").warning(
            "scheduled task %s has an invalid session id, skipping", task.id
        )
        return
    if not session_path.exists():
        logging.getLogger("uvicorn").warning(
            "scheduled task %s: session %s no longer exists, skipping",
            task.id,
            task.session_id,
        )
        return
    try:
        messages = load_session(session_path)
    except (OSError, ValueError):
        logging.getLogger("uvicorn").exception(
            "scheduled task %s: could not load session %s", task.id, task.session_id
        )
        return
    messages.append(cast(ChatCompletionMessageParam, {"role": "user", "content": task.prompt}))
    try:
        for _ in run_chat_stream(session_path, messages, force_yolo=True):
            pass
    except Exception:
        logging.getLogger("uvicorn").exception("scheduled task %s failed", task.id)


def _run_scheduled_task_worker(task: scheduled_tasks.ScheduledTask) -> None:
    """Runs one task outside the scheduler loop and always frees its slot."""
    try:
        _run_scheduled_task(task)
    finally:
        _scheduled_task_slots.release()


def _dispatch_due_scheduled_tasks(now: datetime) -> None:
    """Starts due tasks independently, with a small concurrency ceiling. A
    task may wait on the model for a while and must not hold up the poll
    loop, but an unbounded thread per task would be its own availability
    problem. Tasks left due because both slots are busy are retried next
    poll - not marked fired until actually dispatched."""
    for task in scheduled_tasks.due_tasks(now):
        if not _scheduled_task_slots.acquire(blocking=False):
            logging.getLogger("uvicorn").warning(
                "scheduled task %s delayed: all %d task slots are busy",
                task.id,
                SCHEDULED_TASKS_MAX_CONCURRENT,
            )
            continue
        scheduled_tasks.mark_fired(task.id, now)
        try:
            threading.Thread(
                target=_run_scheduled_task_worker,
                args=(task,),
                daemon=True,
                name=f"triton-scheduled-{task.id[:8]}",
            ).start()
        except Exception:
            _scheduled_task_slots.release()
            logging.getLogger("uvicorn").exception("scheduled task %s could not start", task.id)


def _scheduled_tasks_poll_loop() -> None:
    """Runs in its own daemon thread (started from lifespan), never as an
    asyncio task: run_chat_stream is a blocking generator, so driving it on
    the event loop would stall every other request. Same threading.Thread
    pattern as agents/subagents.py and agents/orchestrator.py."""
    while not _scheduler_stop_event.is_set():
        try:
            _dispatch_due_scheduled_tasks(datetime.now(UTC))
        except Exception:
            logging.getLogger("uvicorn").exception("scheduled task poll failed")
        _scheduler_stop_event.wait(SCHEDULED_TASKS_POLL_INTERVAL_SECONDS)
