import secrets

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from triton.api import state
from triton.deployment import DeploymentProfile
from triton.llm.api import get_model

router = APIRouter()


@router.get("/health", tags=["Health"])
def health() -> dict[str, bool | str]:
    return {"ok": True, "model": get_model()}


class WebLoginRequest(BaseModel):
    username: str
    password: str


@router.get("/auth/session", tags=["Health"])
def web_session(request: Request) -> dict[str, bool]:
    return {"authenticated": bool(request.session.get("web_authenticated"))}


@router.post("/auth/login", tags=["Health"])
def web_login(body: WebLoginRequest, request: Request) -> dict[str, bool]:
    config = state.WEB_AUTH_CONFIG
    if state.DEPLOYMENT_PROFILE is not DeploymentProfile.WEB or config is None:
        raise HTTPException(404, "web authentication is unavailable")
    limiter = state.WEB_LOGIN_RATE_LIMITER
    client_key = request.client.host if request.client else "unknown"
    retry_after = limiter.retry_after(client_key)
    if retry_after is not None:
        raise HTTPException(
            429, "too many failed login attempts", headers={"Retry-After": str(retry_after)}
        )
    if not (
        secrets.compare_digest(body.username.encode(), config.username.encode())
        and secrets.compare_digest(body.password.encode(), config.password.encode())
    ):
        limiter.record_failure(client_key)
        raise HTTPException(401, "invalid credentials")
    limiter.reset(client_key)
    request.session.clear()
    request.session["web_authenticated"] = True
    return {"ok": True}


@router.post("/auth/logout", tags=["Health"])
def web_logout(request: Request) -> dict[str, bool]:
    request.session.clear()
    return {"ok": True}
