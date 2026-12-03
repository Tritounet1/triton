"""/openrouter/models used to hit OpenRouter's real API on every single
call - the desktop app's own startup and every reopen of Settings > Modele
each cost a fresh round-trip. These pin down the cache-with-TTL behavior
that fixed it (mirrors pricing.py's get_price(), same shape), with
requests.get monkeypatched so no network call happens."""

from types import SimpleNamespace

import pytest
import requests

from triton.api import models as models_api


@pytest.fixture(autouse=True)
def _reset_cache():
    """Each test starts from a clean slate - these are module-level
    globals that would otherwise leak state between tests."""
    models_api._models_cache = None
    models_api._models_cache_time = 0.0
    yield
    models_api._models_cache = None
    models_api._models_cache_time = 0.0


def _fake_openrouter_response(model_id: str = "test/model"):
    return SimpleNamespace(
        raise_for_status=lambda: None,
        json=lambda: {
            "data": [
                {
                    "id": model_id,
                    "name": "Test Model",
                    "context_length": 128000,
                    "pricing": {"prompt": "0.000001", "completion": "0.000002"},
                    "supported_parameters": ["tools"],
                    "architecture": {"input_modalities": ["text", "image"]},
                }
            ]
        },
    )


def test_first_call_hits_the_network_and_populates_the_cache(monkeypatch):
    calls = []
    monkeypatch.setattr(
        requests, "get", lambda *a, **k: (calls.append(1), _fake_openrouter_response())[1]
    )

    models = models_api.list_openrouter_models()

    assert len(calls) == 1
    assert models == [
        {
            "id": "test/model",
            "name": "Test Model",
            "context_length": 128000,
            "prompt_price": 1.0,
            "completion_price": 2.0,
            "supports_tools": True,
            "supports_images": True,
            "supports_files": False,
        }
    ]
    assert models_api._models_cache == models


def test_second_call_within_ttl_serves_the_cache_no_network_call(monkeypatch):
    calls = []
    monkeypatch.setattr(
        requests, "get", lambda *a, **k: (calls.append(1), _fake_openrouter_response())[1]
    )

    first = models_api.list_openrouter_models()
    second = models_api.list_openrouter_models()

    assert len(calls) == 1
    assert first == second


def test_cache_is_refetched_once_the_ttl_expires(monkeypatch):
    calls = []
    monkeypatch.setattr(
        requests, "get", lambda *a, **k: (calls.append(1), _fake_openrouter_response())[1]
    )

    models_api.list_openrouter_models()
    # simulate the TTL having elapsed, without an actual sleep
    models_api._models_cache_time -= models_api._MODELS_CACHE_TTL_SECONDS + 1
    models_api.list_openrouter_models()

    assert len(calls) == 2


def test_network_failure_serves_the_stale_cache_instead_of_erroring(monkeypatch):
    monkeypatch.setattr(requests, "get", lambda *a, **k: _fake_openrouter_response())
    first = models_api.list_openrouter_models()

    # cache now expired and OpenRouter unreachable
    models_api._models_cache_time -= models_api._MODELS_CACHE_TTL_SECONDS + 1

    def _boom(*_a: object, **_k: object):
        raise requests.RequestException("network is down")

    monkeypatch.setattr(requests, "get", _boom)

    second = models_api.list_openrouter_models()
    assert second == first


def test_batch_variants_are_filtered_out(monkeypatch):
    def _response():
        return SimpleNamespace(
            raise_for_status=lambda: None,
            json=lambda: {
                "data": [
                    {
                        "id": "openai/gpt-6-astra",
                        "name": "GPT-6 Astra",
                        "context_length": 128000,
                        "pricing": {"prompt": "0.000001", "completion": "0.000002"},
                        "supported_parameters": ["tools"],
                        "architecture": {"input_modalities": ["text"]},
                    },
                    {
                        "id": "openai/gpt-6-astra:batch",
                        "name": "GPT-6 Astra (batch)",
                        "context_length": 128000,
                        "pricing": {"prompt": "0.0000005", "completion": "0.000001"},
                        "supported_parameters": ["tools"],
                        "architecture": {"input_modalities": ["text"]},
                    },
                ]
            },
        )

    monkeypatch.setattr(requests, "get", lambda *a, **k: _response())

    models = models_api.list_openrouter_models()

    ids = [m["id"] for m in models]
    assert ids == ["openai/gpt-6-astra"]


def test_network_failure_with_no_cache_yet_raises(monkeypatch):
    def _boom(*_a: object, **_k: object):
        raise requests.RequestException("network is down")

    monkeypatch.setattr(requests, "get", _boom)

    with pytest.raises(Exception, match="could not reach OpenRouter"):
        models_api.list_openrouter_models()
