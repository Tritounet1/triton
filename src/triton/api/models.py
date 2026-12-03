import time
from typing import TypedDict, cast

import requests
from fastapi import APIRouter, HTTPException
from openai.types.chat import ChatCompletionMessageParam
from pydantic import BaseModel, Field

from triton.llm.api import call_chat
from triton.llm.pricing import estimate_cost

router = APIRouter()


class ModelComparisonRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=20_000)
    models: list[str] = Field(min_length=2, max_length=4)


@router.post("/models/compare", tags=["Models"])
def compare_models(body: ModelComparisonRequest) -> list[dict[str, object]]:
    results: list[dict[str, object]] = []
    for model in dict.fromkeys(body.models):
        started = time.perf_counter()
        try:
            result = call_chat(
                cast(list[ChatCompletionMessageParam], [{"role": "user", "content": body.prompt}]),
                model=model,
            )
            results.append(
                {
                    "model": result.model,
                    "content": result.content or "",
                    "duration_ms": round((time.perf_counter() - started) * 1000),
                    "cost_usd": estimate_cost(
                        result.model, result.prompt_tokens, result.completion_tokens
                    ),
                    "tool_calls": len(result.tool_calls),
                    "total_tokens": result.total_tokens,
                }
            )
        except Exception as exc:
            results.append(
                {
                    "model": model,
                    "error": str(exc),
                    "duration_ms": round((time.perf_counter() - started) * 1000),
                    "cost_usd": None,
                    "tool_calls": 0,
                    "total_tokens": 0,
                }
            )
    return results


class ModelInfo(TypedDict):
    id: str
    name: str
    context_length: int
    prompt_price: float
    completion_price: float
    supports_tools: bool
    supports_images: bool
    supports_files: bool


class ImageModelInfo(TypedDict):
    id: str
    name: str
    description: str


# short-lived: the catalog barely changes minute to minute, but a short TTL
# still saves a fresh OpenRouter round-trip on every app startup or Settings
# open - see pricing.py's get_price() for the same shape, kept separate
# since that one only needs price, not this endpoint's fuller data.
_MODELS_CACHE_TTL_SECONDS = 300
_models_cache: list[ModelInfo] | None = None
_models_cache_time = 0.0
_image_models_cache: list[ImageModelInfo] | None = None
_image_models_cache_time = 0.0


@router.get("/openrouter/models", tags=["Models"])
def list_openrouter_models() -> list[ModelInfo]:
    """Proxies OpenRouter's public model catalog (no API key required),
    trimmed to what the desktop model picker needs: id/name, context size,
    price per million tokens, whether it supports function calling (this
    harness is unusable without it), and image/PDF input support (drives
    the composer's attach button)."""
    global _models_cache, _models_cache_time

    cache_age = time.monotonic() - _models_cache_time
    if _models_cache is not None and cache_age < _MODELS_CACHE_TTL_SECONDS:
        return _models_cache

    try:
        resp = requests.get("https://openrouter.ai/api/v1/models", timeout=15)
        resp.raise_for_status()
    except requests.RequestException as e:
        if _models_cache is not None:
            # OpenRouter hiccup: serve the last known catalog rather than
            # break the model picker over a transient network error.
            return _models_cache
        raise HTTPException(502, f"could not reach OpenRouter ({e})") from e

    models: list[ModelInfo] = []
    for m in resp.json().get("data", []):
        # ":batch" variants are OpenRouter's async, delayed-response tier -
        # not a fit for this harness's synchronous chat loop. Filtered here
        # (the single source every picker reads from) rather than per picker.
        if m["id"].endswith(":batch"):
            continue
        pricing = m.get("pricing") or {}
        try:
            prompt_price = float(pricing.get("prompt", 0)) * 1_000_000
            completion_price = float(pricing.get("completion", 0)) * 1_000_000
        except (TypeError, ValueError):
            continue
        architecture = m.get("architecture") or {}
        models.append(
            {
                "id": m["id"],
                "name": m.get("name") or m["id"],
                "context_length": m.get("context_length") or 0,
                "prompt_price": round(prompt_price, 4),
                "completion_price": round(completion_price, 4),
                "supports_tools": "tools" in (m.get("supported_parameters") or []),
                "supports_images": "image" in (architecture.get("input_modalities") or []),
                "supports_files": "file" in (architecture.get("input_modalities") or []),
            }
        )
    _models_cache = models
    _models_cache_time = time.monotonic()
    return models


@router.get("/openrouter/image-models", tags=["Models"])
def list_openrouter_image_models() -> list[ImageModelInfo]:
    """Lists image-generation models from OpenRouter's separate catalog."""
    global _image_models_cache, _image_models_cache_time

    cache_age = time.monotonic() - _image_models_cache_time
    if _image_models_cache is not None and cache_age < _MODELS_CACHE_TTL_SECONDS:
        return _image_models_cache

    try:
        resp = requests.get("https://openrouter.ai/api/v1/images/models", timeout=15)
        resp.raise_for_status()
    except requests.RequestException as exc:
        if _image_models_cache is not None:
            return _image_models_cache
        raise HTTPException(502, f"could not reach OpenRouter ({exc})") from exc

    models: list[ImageModelInfo] = []
    for item in resp.json().get("data", []):
        if not isinstance(item, dict):
            continue
        model_id = item.get("id")
        if not isinstance(model_id, str) or not model_id:
            continue
        name = item.get("name")
        description = item.get("description")
        models.append(
            {
                "id": model_id,
                "name": name if isinstance(name, str) and name else model_id,
                "description": description if isinstance(description, str) else "",
            }
        )
    _image_models_cache = models
    _image_models_cache_time = time.monotonic()
    return models


def model_supports_images(model_id: str) -> bool:
    try:
        catalog = list_openrouter_models()
    except HTTPException:
        return False
    return any(model["id"] == model_id and model["supports_images"] for model in catalog)
