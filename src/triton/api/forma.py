from collections.abc import Iterator

import requests
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

from triton import mcp_client
from triton.api import state
from triton.api.deps import _session_file_path
from triton.forma import (
    ACTIVATE_TIMEOUT,
    FORMA_SERVER_NAME,
    INSTALL_TIMEOUT,
    PREVIEW_FILE_PATTERN,
    SCENE_CONTENT_TYPES,
    SCENE_FILE_PATTERN,
    FormaConfig,
    active_version,
    delete_conversation,
    forma_request,
    is_valid_version,
)
from triton.mcp_client import conversation_id_for

router = APIRouter()


def _config() -> FormaConfig:
    config = state.FORMA_CONFIG
    if config is None:
        raise HTTPException(404, "Forma is not enabled")
    return config


def _call(method: str, path: str, timeout: float = 30.0) -> tuple[requests.Response, FormaConfig]:
    config = _config()
    try:
        return forma_request(config, method, path, timeout=timeout), config
    except requests.Timeout as exc:
        raise HTTPException(504, "forma-studio did not answer in time") from exc
    except requests.RequestException as exc:
        raise HTTPException(502, "forma-studio is unreachable") from exc


def _json_response(response: requests.Response) -> Response:
    try:
        payload = response.json()
    except ValueError:
        payload = {"error": response.text[:500] or f"forma-studio returned {response.status_code}"}
    return JSONResponse(payload, status_code=response.status_code)


def _validated_version(version: str) -> str:
    if not is_valid_version(version):
        raise HTTPException(400, "invalid version")
    return version


def _conversation_id(session_id: str) -> str:
    _session_file_path(session_id)
    return conversation_id_for(session_id)


def _refresh_forma_server() -> None:
    if mcp_client.manager.is_builtin(FORMA_SERVER_NAME):
        mcp_client.manager.reconnect(FORMA_SERVER_NAME)


@router.get("/forma/status", tags=["Forma"])
def forma_status() -> dict[str, object]:
    config = state.FORMA_CONFIG
    if config is None:
        return {"enabled": False, "connected": False, "active_version": None}
    conn = mcp_client.manager.connections.get(FORMA_SERVER_NAME)
    return {
        "enabled": True,
        "connected": bool(conn and conn.connected),
        "active_version": active_version(config),
    }


@router.get("/forma/versions", tags=["Forma"])
def list_versions() -> Response:
    response, _ = _call("GET", "/versions")
    return _json_response(response)


@router.post("/forma/versions/check", tags=["Forma"])
def check_versions() -> Response:
    response, _ = _call("POST", "/versions/check", timeout=60.0)
    return _json_response(response)


@router.post("/forma/versions/{version}/install", tags=["Forma"])
def install_version(version: str) -> Response:
    response, _ = _call(
        "POST", f"/versions/{_validated_version(version)}/install", timeout=INSTALL_TIMEOUT
    )
    return _json_response(response)


@router.post("/forma/versions/{version}/activate", tags=["Forma"])
def activate_version(version: str) -> Response:
    response, _ = _call(
        "POST", f"/versions/{_validated_version(version)}/activate", timeout=ACTIVATE_TIMEOUT
    )
    if response.ok:
        _refresh_forma_server()
    return _json_response(response)


@router.delete("/forma/versions/{version}", tags=["Forma"])
def delete_version(version: str) -> Response:
    response, _ = _call("DELETE", f"/versions/{_validated_version(version)}")
    return _json_response(response)


@router.get("/forma/sessions/{session_id}/scenes", tags=["Forma"])
def list_scenes(session_id: str, request: Request) -> Response:
    conversation_id = _conversation_id(session_id)
    response, _ = _call("GET", f"/conversations/{conversation_id}/scenes")
    if not response.ok:
        return _json_response(response)
    try:
        payload = response.json()
    except ValueError as exc:
        raise HTTPException(502, "forma-studio returned an invalid response") from exc
    prefix = f"{request.scope.get('root_path', '')}/forma/sessions/{session_id}/scenes"
    scenes = payload.get("scenes") if isinstance(payload, dict) else None
    for scene in scenes if isinstance(scenes, list) else []:
        if not isinstance(scene, dict):
            continue
        scene_id = scene.get("id")
        urls = scene.get("urls")
        if not isinstance(scene_id, str) or not isinstance(urls, dict):
            continue
        scene["urls"] = {
            ext: f"{prefix}/{scene_id}.{ext}" for ext in SCENE_CONTENT_TYPES if ext in urls
        }
    return JSONResponse(payload)


def _stream_file(path: str, media_type: str, headers: dict[str, str]) -> Response:
    config = _config()
    try:
        upstream = forma_request(config, "GET", path, timeout=60.0, stream=True)
    except requests.RequestException as exc:
        raise HTTPException(502, "forma-studio is unreachable") from exc
    if not upstream.ok:
        try:
            return _json_response(upstream)
        finally:
            upstream.close()

    def body() -> Iterator[bytes]:
        try:
            yield from upstream.iter_content(chunk_size=64 * 1024)
        finally:
            upstream.close()

    length = upstream.headers.get("Content-Length")
    if length is not None and length.isdigit():
        headers = {**headers, "Content-Length": length}
    return StreamingResponse(body(), media_type=media_type, headers=headers)


@router.get("/forma/sessions/{session_id}/scenes/{filename}", tags=["Forma"])
def get_scene_file(session_id: str, filename: str) -> Response:
    conversation_id = _conversation_id(session_id)
    match = SCENE_FILE_PATTERN.fullmatch(filename)
    if match is None:
        raise HTTPException(400, "invalid scene file")
    scene_id, ext = match.group(1), match.group(2)
    return _stream_file(
        f"/conversations/{conversation_id}/scenes/{scene_id}.{ext}",
        SCENE_CONTENT_TYPES[ext],
        {"Content-Disposition": f'attachment; filename="{session_id}-{scene_id}.{ext}"'},
    )


@router.get("/forma/sessions/{session_id}/previews/{filename}", tags=["Forma"])
def get_preview_file(session_id: str, filename: str) -> Response:
    conversation_id = _conversation_id(session_id)
    match = PREVIEW_FILE_PATTERN.fullmatch(filename)
    if match is None:
        raise HTTPException(400, "invalid preview file")
    preview_id = match.group(1)
    return _stream_file(
        f"/conversations/{conversation_id}/previews/{preview_id}.png",
        "image/png",
        {"Cache-Control": "private, max-age=31536000, immutable"},
    )


def delete_session_scenes(session_id: str) -> None:
    config = state.FORMA_CONFIG
    if config is None:
        return
    delete_conversation(config, session_id)
