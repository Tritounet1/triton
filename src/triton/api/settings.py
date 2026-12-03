from typing import TypedDict

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from triton.agents import orchestrator
from triton.llm.api import get_model, is_api_key_configured
from triton.llm.model_roles import ROLE_MODELS
from triton.storage.logs import current_month_cost
from triton.storage.settings import (
    DEFAULT_MAX_SUBTASKS,
    MAX_MAX_SUBTASKS,
    load_image_model,
    load_max_subtasks,
    load_monthly_budget,
    load_role_model_overrides,
    load_tool_previews_enabled,
    save_image_model,
    save_max_subtasks,
    save_model,
    save_monthly_budget,
    save_multi_agent_roles,
    save_openrouter_api_key,
    save_role_model_override,
    save_tavily_api_key,
    save_tool_previews_enabled,
)
from triton.tools import is_tavily_configured

router = APIRouter()


class ModelUpdate(BaseModel):
    model: str


class BudgetUpdate(BaseModel):
    monthly_budget_usd: float | None = None


@router.get("/settings/model", tags=["Settings"])
def get_current_model() -> dict[str, str]:
    return {"model": get_model()}


@router.put("/settings/model", tags=["Settings"])
def set_current_model(body: ModelUpdate) -> dict[str, str]:
    save_model(body.model)
    return {"model": body.model}


@router.get("/settings/image_model", tags=["Settings"])
def get_current_image_model() -> dict[str, str]:
    return {"model": load_image_model()}


@router.put("/settings/image_model", tags=["Settings"])
def set_current_image_model(body: ModelUpdate) -> dict[str, str]:
    save_image_model(body.model)
    return {"model": body.model}


@router.get("/settings/budget", tags=["Settings"])
def get_monthly_budget() -> dict[str, float | None]:
    return {"monthly_budget_usd": load_monthly_budget()}


@router.put("/settings/budget", tags=["Settings"])
def set_monthly_budget(body: BudgetUpdate) -> dict[str, float | None]:
    save_monthly_budget(body.monthly_budget_usd)
    return {"monthly_budget_usd": body.monthly_budget_usd}


class BudgetStatus(BaseModel):
    monthly_budget_usd: float | None
    spent_usd: float
    exceeded: bool


@router.get("/settings/budget/status", tags=["Settings"])
def get_budget_status() -> BudgetStatus:
    """The single source of truth for "is the monthly budget exceeded" -
    the same current_month_cost() run_chat_stream/dispatch_orchestrator
    actually gate new calls on, rather than a client recomputing its own
    version from raw /logs events (which could drift from what's really
    being enforced, e.g. by missing an event type)."""
    budget = load_monthly_budget()
    spent = current_month_cost()
    return BudgetStatus(
        monthly_budget_usd=budget,
        spent_usd=spent,
        exceeded=budget is not None and spent > budget,
    )


class ApiKeyUpdate(BaseModel):
    api_key: str


@router.get("/settings/api_key", tags=["Settings"])
def get_api_key_status() -> dict[str, bool]:
    # never echoes the key itself back, only whether one is configured -
    # the Settings UI shows a blank password field either way, never the
    # real value once saved.
    return {"configured": is_api_key_configured()}


@router.put("/settings/api_key", tags=["Settings"])
def set_api_key(body: ApiKeyUpdate) -> dict[str, bool]:
    save_openrouter_api_key(body.api_key.strip() or None)
    return {"configured": is_api_key_configured()}


class TavilyKeyUpdate(BaseModel):
    api_key: str


@router.get("/settings/tavily_key", tags=["Settings"])
def get_tavily_key_status() -> dict[str, bool]:
    """Unlike OpenRouter's key, Tavily is optional - web_search falls back
    to scraping DuckDuckGo when this isn't configured (see tools/web.py),
    it's never a hard blocker like a missing OpenRouter key is."""
    return {"configured": is_tavily_configured()}


@router.put("/settings/tavily_key", tags=["Settings"])
def set_tavily_key(body: TavilyKeyUpdate) -> dict[str, bool]:
    save_tavily_api_key(body.api_key.strip() or None)
    return {"configured": is_tavily_configured()}


class RoleModelInfo(TypedDict):
    role: str
    default_model: str
    model: str
    is_override: bool


class RoleModelUpdate(BaseModel):
    role: str
    # None (or omitted) clears the override, falling back to ROLE_MODELS's
    # default for that role again.
    model: str | None = None


def _role_models_status() -> list[RoleModelInfo]:
    overrides = load_role_model_overrides()
    return [
        {
            "role": role,
            "default_model": default,
            "model": overrides.get(role, default),
            "is_override": role in overrides,
        }
        for role, default in ROLE_MODELS.items()
    ]


@router.get("/settings/role_models", tags=["Settings"])
def get_role_models() -> list[RoleModelInfo]:
    return _role_models_status()


@router.put("/settings/role_models", tags=["Settings"])
def set_role_model(body: RoleModelUpdate) -> list[RoleModelInfo]:
    if body.role not in ROLE_MODELS:
        raise HTTPException(404, f"unknown role: {body.role}")
    save_role_model_override(body.role, body.model)
    return _role_models_status()


class MaxSubtasksUpdate(BaseModel):
    # None clears the override, falling back to DEFAULT_MAX_SUBTASKS again
    value: int | None = None


@router.get("/settings/max_subtasks", tags=["Settings"])
def get_max_subtasks() -> dict[str, int]:
    return {"value": load_max_subtasks(), "default": DEFAULT_MAX_SUBTASKS, "max": MAX_MAX_SUBTASKS}


@router.put("/settings/max_subtasks", tags=["Settings"])
def set_max_subtasks(body: MaxSubtasksUpdate) -> dict[str, int]:
    if body.value is not None and not (1 <= body.value <= MAX_MAX_SUBTASKS):
        raise HTTPException(400, f"value must be between 1 and {MAX_MAX_SUBTASKS}")
    save_max_subtasks(body.value)
    return {"value": load_max_subtasks(), "default": DEFAULT_MAX_SUBTASKS, "max": MAX_MAX_SUBTASKS}


class MultiAgentRoleModel(BaseModel):
    id: str
    label: str
    description: str
    can_write: bool = False
    system_prompt: str = ""


def _roles_status() -> list[MultiAgentRoleModel]:
    return [
        MultiAgentRoleModel(
            id=r.id,
            label=r.label,
            description=r.description,
            can_write=r.can_write,
            system_prompt=r.system_prompt,
        )
        for r in orchestrator.load_roles()
    ]


@router.get("/settings/multi_agent_roles", tags=["Settings"])
def get_multi_agent_roles() -> list[MultiAgentRoleModel]:
    """The multi-agent orchestrator's configured role set - DEFAULT_ROLES
    unless the Settings UI saved a custom list. Each role's `id` also keys
    its /settings/role_models entry - see orchestrator.py's MultiAgentRole
    docstring for what renaming vs. removing/adding an id means."""
    return _roles_status()


class MultiAgentRolesUpdate(BaseModel):
    roles: list[MultiAgentRoleModel]


@router.put("/settings/multi_agent_roles", tags=["Settings"])
def set_multi_agent_roles(body: MultiAgentRolesUpdate) -> list[MultiAgentRoleModel]:
    if not body.roles:
        raise HTTPException(400, "at least one role is required")
    ids = [r.id.strip() for r in body.roles]
    if any(not i for i in ids):
        raise HTTPException(400, "every role needs a non-empty id")
    if len(set(ids)) != len(ids):
        raise HTTPException(400, "role ids must be unique")

    save_multi_agent_roles([r.model_dump() for r in body.roles])
    return _roles_status()


@router.post("/settings/multi_agent_roles/reset", tags=["Settings"])
def reset_multi_agent_roles() -> list[MultiAgentRoleModel]:
    save_multi_agent_roles(None)
    return _roles_status()


class ToolPreviewsUpdate(BaseModel):
    enabled: bool


@router.get("/settings/tool_previews", tags=["Settings"])
def get_tool_previews() -> dict[str, bool]:
    return {"enabled": load_tool_previews_enabled()}


@router.put("/settings/tool_previews", tags=["Settings"])
def set_tool_previews(body: ToolPreviewsUpdate) -> dict[str, bool]:
    save_tool_previews_enabled(body.enabled)
    return {"enabled": body.enabled}
