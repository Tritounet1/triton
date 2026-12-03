from typing import Any, cast

import pytest
from fastapi.testclient import TestClient
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

import server
from triton.api import state
from triton.deployment import DeploymentProfile, WebAuthConfig
from triton.login_rate_limit import LoginRateLimiter, load_login_rate_limiter


class FakeClock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def web_client(monkeypatch, clock):
    limiter = LoginRateLimiter(max_attempts=3, window_seconds=60, clock=clock)
    monkeypatch.setattr(state, "DEPLOYMENT_PROFILE", DeploymentProfile.WEB)
    monkeypatch.setattr(
        state,
        "WEB_AUTH_CONFIG",
        WebAuthConfig(username="admin", password="password", session_secret="test-secret"),
    )
    monkeypatch.setattr(state, "WEB_LOGIN_RATE_LIMITER", limiter)
    with TestClient(server.app) as client:
        yield client


def _login(client: TestClient, password: str):
    return client.post("/auth/login", json={"username": "admin", "password": password})


def test_login_returns_429_after_too_many_failures(web_client, clock):
    statuses = [_login(web_client, "wrong").status_code for _ in range(3)]
    clock.now += 20
    blocked = _login(web_client, "password")

    assert statuses == [401, 401, 401]
    assert blocked.status_code == 429
    assert blocked.headers["Retry-After"] == "40"


def test_successful_login_resets_failures(web_client):
    first = [_login(web_client, "wrong").status_code for _ in range(2)]
    success = _login(web_client, "password")
    after = [_login(web_client, "wrong").status_code for _ in range(3)]

    assert first == [401, 401]
    assert success.status_code == 200
    assert after == [401, 401, 401]
    assert _login(web_client, "password").status_code == 429


def test_login_is_allowed_again_after_the_window_expires(web_client, clock):
    for _ in range(3):
        _login(web_client, "wrong")
    assert _login(web_client, "password").status_code == 429

    clock.now += 60

    assert _login(web_client, "password").status_code == 200


def test_limiter_tracks_clients_separately(clock):
    limiter = LoginRateLimiter(max_attempts=2, window_seconds=60, clock=clock)
    limiter.record_failure("1.1.1.1")
    limiter.record_failure("1.1.1.1")

    assert limiter.retry_after("1.1.1.1") == 60
    assert limiter.retry_after("2.2.2.2") is None


def test_limiter_failures_from_an_expired_window_start_a_new_one(clock):
    limiter = LoginRateLimiter(max_attempts=2, window_seconds=60, clock=clock)
    limiter.record_failure("1.1.1.1")
    clock.now += 61
    limiter.record_failure("1.1.1.1")

    assert limiter.retry_after("1.1.1.1") is None


def test_limiter_reads_limits_from_the_environment(monkeypatch):
    monkeypatch.setenv("TRITON_WEB_LOGIN_MAX_ATTEMPTS", "7")
    monkeypatch.setenv("TRITON_WEB_LOGIN_WINDOW_SECONDS", "120")

    limiter = load_login_rate_limiter()

    assert (limiter.max_attempts, limiter.window_seconds) == (7, 120)


def test_limiter_defaults(monkeypatch):
    monkeypatch.delenv("TRITON_WEB_LOGIN_MAX_ATTEMPTS", raising=False)
    monkeypatch.delenv("TRITON_WEB_LOGIN_WINDOW_SECONDS", raising=False)

    limiter = load_login_rate_limiter()

    assert (limiter.max_attempts, limiter.window_seconds) == (5, 900)


def _proxied_login(client: TestClient, password: str, forwarded_for: str):
    return client.post(
        "/auth/login",
        json={"username": "admin", "password": password},
        headers={"X-Forwarded-For": forwarded_for},
    )


def _behind_proxy(trusted_hosts: str) -> TestClient:
    proxied = ProxyHeadersMiddleware(cast(Any, server.app), trusted_hosts=trusted_hosts)
    return TestClient(cast(Any, proxied))


def test_limiter_keys_on_the_forwarded_client_from_a_trusted_proxy(web_client):
    with _behind_proxy("testclient") as client:
        attacker = [_proxied_login(client, "wrong", "203.0.113.5").status_code for _ in range(4)]
        other_user = _proxied_login(client, "password", "198.51.100.7")

    assert attacker == [401, 401, 401, 429]
    assert other_user.status_code == 200


def test_limiter_ignores_forwarded_headers_from_an_untrusted_peer(web_client):
    with _behind_proxy("127.0.0.1") as client:
        statuses = [
            _proxied_login(client, "wrong", f"203.0.113.{index}").status_code for index in range(4)
        ]

    assert statuses == [401, 401, 401, 429]


def test_login_with_non_ascii_credentials_is_rejected_not_a_server_error(web_client):
    response = web_client.post("/auth/login", json={"username": "admïn", "password": "pässwörd"})

    assert response.status_code == 401


def test_login_accepts_matching_non_ascii_credentials(monkeypatch, web_client):
    monkeypatch.setattr(
        state,
        "WEB_AUTH_CONFIG",
        WebAuthConfig(username="admïn", password="pässwörd", session_secret="test-secret"),
    )

    response = web_client.post("/auth/login", json={"username": "admïn", "password": "pässwörd"})

    assert response.status_code == 200


def test_limiter_prunes_expired_entries_once_it_tracks_too_many_clients(clock):
    limiter = LoginRateLimiter(max_attempts=2, window_seconds=60, clock=clock, prune_threshold=3)
    for host in ("10.0.0.1", "10.0.0.2", "10.0.0.3"):
        limiter.record_failure(host)
    clock.now += 60
    limiter.record_failure("10.0.0.4")

    assert len(limiter._attempts) == 1
    assert limiter.retry_after("10.0.0.4") is None


def test_limiter_keeps_active_entries_when_pruning(clock):
    limiter = LoginRateLimiter(max_attempts=1, window_seconds=60, clock=clock, prune_threshold=2)
    limiter.record_failure("10.0.0.1")
    clock.now += 30
    limiter.record_failure("10.0.0.2")
    clock.now += 30
    limiter.record_failure("10.0.0.3")

    assert set(limiter._attempts) == {"10.0.0.2", "10.0.0.3"}
    assert limiter.retry_after("10.0.0.2") == 30
