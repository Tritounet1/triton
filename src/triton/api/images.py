from typing import cast

from fastapi import APIRouter, HTTPException
from openai.types.chat import ChatCompletionMessageParam
from pydantic import BaseModel

from triton.api.chat import Attachment, build_user_content, validate_image_references
from triton.api.deps import MAX_TITLE_CHARS, _require_profile_project_access, resolve_session
from triton.llm.api import generate_image, is_api_key_configured
from triton.storage.logs import current_month_cost, log_event
from triton.storage.sessions import save_session, save_title
from triton.storage.settings import load_image_model, load_monthly_budget

router = APIRouter()


class ImageGenerateRequest(BaseModel):
    session_id: str | None = None
    prompt: str
    project_id: str | None = None
    attachments: list[Attachment] = []
    # Omit to use the dedicated global image setting; passing a value is a
    # one-shot choice that never alters that default.
    model: str | None = None


@router.post("/images/generate", tags=["Images"])
def generate_conversation_image(body: ImageGenerateRequest) -> dict[str, object]:
    """Generates an image and persists it as an assistant message.

    The data URL and the producing model live in the regular session JSON,
    so a reload keeps both the image and its correct model avatar.
    """
    _require_profile_project_access(body.project_id)
    prompt = body.prompt.strip()
    if not prompt:
        raise HTTPException(400, "image prompt must not be empty")
    if len(prompt) > 12_000:
        raise HTTPException(400, "image prompt exceeds 12000 characters")
    validate_image_references(body.attachments)
    if not is_api_key_configured():
        raise HTTPException(400, "Aucune clé API OpenRouter configurée.")
    budget = load_monthly_budget()
    if budget is not None and current_month_cost() > budget:
        raise HTTPException(403, "Budget mensuel dépassé - génération bloquée.")

    session_path, messages, is_new = resolve_session(body.session_id, body.project_id)
    messages.append(
        cast(
            ChatCompletionMessageParam,
            {"role": "user", "content": build_user_content(prompt, body.attachments)},
        )
    )
    try:
        result = generate_image(
            prompt,
            body.model,
            [attachment.data_url for attachment in body.attachments],
        )
    except (RuntimeError, ValueError) as exc:
        log_event(
            type="image_generation_error",
            model=body.model or load_image_model(),
            message=str(exc),
        )
        raise HTTPException(502, str(exc)) from exc

    messages.append(
        cast(
            ChatCompletionMessageParam,
            {
                "role": "assistant",
                "content": "",
                "model": result.model,
                "generated_images": result.images,
            },
        )
    )
    save_session(session_path, messages)

    title: str | None = None
    if is_new:
        title = prompt[:MAX_TITLE_CHARS].rstrip()
        if len(prompt) > MAX_TITLE_CHARS:
            title = title[: MAX_TITLE_CHARS - 1].rstrip() + "…"
        save_title(session_path.stem, title)

    log_event(
        type="image_generation",
        session_id=session_path.stem,
        project_id=body.project_id,
        model=result.model,
        prompt_chars=len(prompt),
        reference_count=len(body.attachments),
        image_count=len(result.images),
    )
    return {
        "session_id": session_path.stem,
        "title": title,
        "model": result.model,
        "images": result.images,
    }
