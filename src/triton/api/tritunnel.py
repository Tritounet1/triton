import requests
from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse, Response

from triton import mcp_client
from triton.api import state
from triton.tritunnel import TRITUNNEL_SERVER_NAME, TritunnelConfig

router = APIRouter()

CHECK_TIMEOUT = 120.0
UPDATE_TIMEOUT = 180.0


def _control() -> tuple[TritunnelConfig, str]:
    config = state.TRITUNNEL_CONFIG
    if config is None:
        raise HTTPException(404, "Tritunnel is not enabled")
    if config.control_url is None:
        raise HTTPException(404, "Tritunnel updates are not configured")
    return config, config.control_url


def _call(method: str, path: str, timeout: float = 10.0) -> requests.Response:
    config, control_url = _control()
    try:
        return requests.request(
            method,
            f"{control_url}{path}",
            headers={"Authorization": f"Bearer {config.token}"},
            timeout=timeout,
        )
    except requests.Timeout as exc:
        raise HTTPException(504, "the Tritunnel supervisor did not answer in time") from exc
    except requests.RequestException as exc:
        raise HTTPException(502, "the Tritunnel supervisor is unreachable") from exc


def _json_response(response: requests.Response) -> Response:
    try:
        payload = response.json()
    except ValueError:
        payload = {"error": response.text[:500] or f"supervisor returned {response.status_code}"}
    return JSONResponse(payload, status_code=response.status_code)


def _connected() -> bool:
    conn = mcp_client.manager.connections.get(TRITUNNEL_SERVER_NAME)
    return bool(conn and conn.connected)


def _refresh_tools() -> None:
    if mcp_client.manager.is_builtin(TRITUNNEL_SERVER_NAME):
        mcp_client.manager.reconnect(TRITUNNEL_SERVER_NAME)


@router.get("/tritunnel/status", tags=["Tritunnel"])
def tritunnel_status() -> dict[str, object]:
    config = state.TRITUNNEL_CONFIG
    if config is None:
        return {"enabled": False, "connected": False, "updatable": False, "supervisor": None}
    result: dict[str, object] = {
        "enabled": True,
        "connected": _connected(),
        "updatable": config.control_url is not None,
        "supervisor": None,
        "error": None,
    }
    if config.control_url is not None:
        try:
            response = _call("GET", "/status")
        except HTTPException as exc:
            result["error"] = exc.detail
        else:
            if response.ok:
                result["supervisor"] = response.json()
            else:
                result["error"] = f"supervisor returned {response.status_code}"
    return result


@router.post("/tritunnel/check", tags=["Tritunnel"])
def check_update() -> Response:
    return _json_response(_call("POST", "/check", timeout=CHECK_TIMEOUT))


@router.post("/tritunnel/update", tags=["Tritunnel"])
def install_update() -> Response:
    response = _call("POST", "/update", timeout=UPDATE_TIMEOUT)
    if response.ok:
        _refresh_tools()
    return _json_response(response)


@router.post("/tritunnel/reset", tags=["Tritunnel"])
def reset_to_bundled() -> Response:
    response = _call("POST", "/reset", timeout=60.0)
    if response.ok:
        _refresh_tools()
    return _json_response(response)
