"""Harness-wide settings (selected OpenRouter model, monthly budget...),
persisted to settings.json so choices survive restarts."""

import json

from triton.paths import ROOT_DIR
from triton.storage.keychain import get_secret, set_secret

SETTINGS_FILE = ROOT_DIR / "settings.json"
DEFAULT_MODEL = "anthropic/claude-haiku-4.5"
# The image endpoint has its own model catalog and pricing. Keeping its
# default separate from DEFAULT_MODEL means selecting a chat model never
# accidentally changes image generation (and vice versa).
DEFAULT_IMAGE_MODEL = "openai/gpt-image-2.5-sunburst"


def _load() -> dict[str, object]:
    if not SETTINGS_FILE.exists():
        return {}
    try:
        data = json.loads(SETTINGS_FILE.read_text())
    except (json.JSONDecodeError, OSError):
        return {}
    return data if isinstance(data, dict) else {}


def _save(updates: dict[str, object]) -> None:
    # merges into the existing file rather than overwriting it, so setting
    # the budget doesn't wipe out the selected model and vice versa
    data = _load()
    data.update(updates)
    SETTINGS_FILE.write_text(json.dumps(data, indent=2))


def _remove_legacy_secret(field: str) -> None:
    data = _load()
    if field not in data:
        return
    data.pop(field)
    SETTINGS_FILE.write_text(json.dumps(data, indent=2))


def load_model() -> str:
    model = _load().get("model")
    return model if isinstance(model, str) and model else DEFAULT_MODEL


def save_model(model: str) -> None:
    _save({"model": model})


def load_image_model() -> str:
    model = _load().get("image_model")
    return model if isinstance(model, str) and model else DEFAULT_IMAGE_MODEL


def save_image_model(model: str) -> None:
    _save({"image_model": model})


def load_monthly_budget() -> float | None:
    budget = _load().get("monthly_budget_usd")
    return budget if isinstance(budget, int | float) and budget > 0 else None


def save_monthly_budget(budget: float | None) -> None:
    _save({"monthly_budget_usd": budget})


def load_openrouter_api_key() -> str | None:
    """The key entered through the Settings UI, if any - api.py falls back
    to the OPEN_ROUTER_API_KEY env var (.env) when this is unset, so the
    existing dev/CLI setup keeps working untouched."""
    key = get_secret("openrouter_api_key")
    if key:
        return key
    legacy = _load().get("openrouter_api_key")
    if isinstance(legacy, str) and legacy.strip():
        set_secret("openrouter_api_key", legacy.strip())
        _remove_legacy_secret("openrouter_api_key")
        return legacy.strip()
    return None


def save_openrouter_api_key(key: str | None) -> None:
    set_secret("openrouter_api_key", key.strip() if key else None)
    _remove_legacy_secret("openrouter_api_key")


def load_tavily_api_key() -> str | None:
    """The key entered through the Settings UI, if any - tools/web.py
    falls back to the TAVILY_API_KEY env var (.env) when this is unset,
    same convention as load_openrouter_api_key. Without either, web_search
    skips Tavily entirely and goes straight to the DuckDuckGo fallback -
    Tavily is optional, unlike the OpenRouter key."""
    key = get_secret("tavily_api_key")
    if key:
        return key
    legacy = _load().get("tavily_api_key")
    if isinstance(legacy, str) and legacy.strip():
        set_secret("tavily_api_key", legacy.strip())
        _remove_legacy_secret("tavily_api_key")
        return legacy.strip()
    return None


def save_tavily_api_key(key: str | None) -> None:
    set_secret("tavily_api_key", key.strip() if key else None)
    _remove_legacy_secret("tavily_api_key")


def load_role_model_overrides() -> dict[str, str]:
    """Per-role model overrides set through the Settings UI - model_roles.py's
    hardcoded ROLE_MODELS stays the fallback for any role without one."""
    overrides = _load().get("role_models")
    if not isinstance(overrides, dict):
        return {}
    return {
        role: model
        for role, model in overrides.items()
        if isinstance(role, str) and isinstance(model, str) and model
    }


def save_role_model_override(role: str, model: str | None) -> None:
    """`model=None` clears the override, falling back to ROLE_MODELS's
    default for that role again."""
    overrides = load_role_model_overrides()
    if model:
        overrides[role] = model
    else:
        overrides.pop(role, None)
    _save({"role_models": overrides})


DEFAULT_MAX_SUBTASKS = 6
MAX_MAX_SUBTASKS = 20


def load_max_subtasks() -> int:
    value = _load().get("max_subtasks")
    if isinstance(value, int) and 0 < value <= MAX_MAX_SUBTASKS:
        return value
    return DEFAULT_MAX_SUBTASKS


def save_max_subtasks(value: int | None) -> None:
    """`value=None` clears the override, falling back to
    DEFAULT_MAX_SUBTASKS again."""
    _save({"max_subtasks": value})


def load_multi_agent_roles() -> list[dict[str, object]] | None:
    """Custom multi-agent roles set through the Settings UI, or None if
    never customized. Kept as plain JSON-safe dicts here rather than a
    dataclass: agents/orchestrator.py's MultiAgentRole (and its
    DEFAULT_ROLES fallback for when this is None) is what this data
    actually models, but this storage module is a leaf every other module
    imports from - defining the dataclass here would make orchestrator.py
    import back from storage in a way that's fine, but having storage
    depend on agents/ instead would be circular."""
    roles = _load().get("multi_agent_roles")
    return roles if isinstance(roles, list) else None


def save_multi_agent_roles(roles: list[dict[str, object]] | None) -> None:
    """`roles=None` clears the customization, falling back to
    orchestrator.py's DEFAULT_ROLES again."""
    _save({"multi_agent_roles": roles})


def load_tool_previews_enabled() -> bool:
    value = _load().get("send_tool_previews")
    return value if isinstance(value, bool) else True


def save_tool_previews_enabled(enabled: bool) -> None:
    _save({"send_tool_previews": enabled})


def load_telemetry_capture_payloads() -> bool:
    value = _load().get("telemetry_capture_payloads")
    return value if isinstance(value, bool) else False


def save_telemetry_capture_payloads(enabled: bool) -> None:
    _save({"telemetry_capture_payloads": enabled})


def load_telemetry_retention_days() -> int:
    value = _load().get("telemetry_retention_days")
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else 30


def save_telemetry_retention_days(days: int) -> None:
    _save({"telemetry_retention_days": days})
