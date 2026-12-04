from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse, Response
from scalar_fastapi import get_scalar_api_reference

from triton.api import state
from triton.deployment import DeploymentProfile

router = APIRouter()


def web_index() -> FileResponse:
    index_path = state.WEB_FRONTEND_DIR / "index.html"
    if not index_path.is_file():
        raise HTTPException(503, "the web client has not been built")
    return FileResponse(index_path)


@router.get("/", include_in_schema=False)
def root() -> Response:
    if state.DEPLOYMENT_PROFILE is DeploymentProfile.WEB:
        return web_index()
    """Visiting the API's own base URL in a browser is far more likely to
    be someone looking for the docs than expecting a 404 - send them
    there instead."""
    return RedirectResponse("/docs")


@router.get("/docs", include_in_schema=False)
def scalar_docs(request: Request) -> HTMLResponse:
    """Scalar instead of FastAPI's default Swagger UI at /docs (disabled via
    docs_url=None in api/app.py) - same OpenAPI schema, a nicer page around it.
    Loads its JS from a CDN (jsdelivr), same as Swagger UI's own assets
    normally would. /redoc (FastAPI's own, untouched) stays as a lighter
    read-only alternative."""
    return get_scalar_api_reference(
        openapi_url=request.app.openapi_url,
        title=request.app.title,
        dark_mode=True,
    )


fallback_router = APIRouter()


@fallback_router.get("/{asset_path:path}", include_in_schema=False)
def web_static_file(asset_path: str) -> FileResponse:
    if state.DEPLOYMENT_PROFILE is DeploymentProfile.WEB:
        if state.is_web_page_path(f"/{asset_path}"):
            return web_index()
        target = state.WEB_FRONTEND_DIR / asset_path
        if target.is_relative_to(state.WEB_FRONTEND_DIR) and target.is_file():
            return FileResponse(target)
    raise HTTPException(404, "not found")
