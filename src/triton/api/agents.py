from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from triton.agents import orchestrator, subagents
from triton.api.deps import generate_conversation_title, resolve_session
from triton.llm.agent_loop import turn_index_of
from triton.storage.logs import current_month_cost
from triton.storage.sessions import load_session_project, save_session, save_title
from triton.storage.settings import load_monthly_budget

router = APIRouter()


@router.get("/subagents", tags=["Subagents"])
def list_subagents() -> list[subagents.SubagentTask]:
    return subagents.list_tasks()


class OrchestratorDispatch(BaseModel):
    task: str
    session_id: str | None = None
    project_id: str | None = None


@router.post("/orchestrator", tags=["Orchestrator"])
def dispatch_orchestrator(body: OrchestratorDispatch) -> dict[str, str]:
    """Entry point for the /multi-agents slash command: resolves/creates a
    session exactly like /chat does, saves the task as a normal user
    message, then dispatches the multi-agent run against it - once it
    finishes, its result is appended there too (see
    orchestrator._append_result_to_session), so the conversation reads
    seamlessly afterward."""
    budget = load_monthly_budget()
    if budget is not None and current_month_cost() > budget:
        raise HTTPException(
            402,
            f"monthly budget of ${budget:.2f} exceeded - raise or clear it in Settings "
            "(Logs & costs) to keep running multi-agent tasks",
        )

    session_path, messages, is_new = resolve_session(body.session_id, body.project_id)
    session_id = session_path.stem
    messages.append({"role": "user", "content": body.task})
    turn_index = turn_index_of(messages)

    if is_new:
        save_title(session_id, generate_conversation_title(body.task))

    save_session(session_path, messages)

    project_id = load_session_project(session_id)
    run_id = orchestrator.dispatch(
        body.task, project_id=project_id, session_id=session_id, turn_index=turn_index
    )
    return {"run_id": run_id, "session_id": session_id}


@router.get("/orchestrator/{run_id}", tags=["Orchestrator"])
def get_orchestrator_run(run_id: str) -> orchestrator.OrchestratorRun:
    run = orchestrator.get(run_id)
    if run is None:
        raise HTTPException(404, "orchestrator run not found")
    return run
