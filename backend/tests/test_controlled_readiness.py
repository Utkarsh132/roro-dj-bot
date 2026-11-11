"""Mock-only readiness checks distinguish inventory from a loaded engine."""
import json

import httpx
import pytest
from pydantic import SecretStr

from app.services.admission import ReadinessProbe
from test_private_beta_limits import settings


KEY = SecretStr("synthetic-readiness-control-key-32chars")
EPOCH = "abcdef0123456789" * 2


def capabilities(**overrides):
    return {"protocol": "roro-generation-control-v1", "epoch": EPOCH, "engine_ready": True} | overrides


@pytest.mark.asyncio
async def test_controlled_ready_requires_authenticated_engine_barrier_and_caches_without_generation():
    requests, now, ready = [], [0.0], [False]

    def handle(request):
        requests.append(request)
        assert request.method == "GET"
        if request.url.path == "/v1/models":
            assert "X-Roro-Model-Control" not in request.headers
            return httpx.Response(200, json={"data": [{"id": "advertised-before-loading"}]})
        assert request.url.path == "/roro/capabilities"
        assert request.headers["X-Roro-Model-Control"] == KEY.get_secret_value()
        return httpx.Response(200 if ready[0] else 503, json=capabilities(engine_ready=ready[0],
            **({} if ready[0] else {"error": "engine_initializing"})))

    probe = ReadinessProbe(settings(mlx_url="http://127.0.0.1:8080", mlx_control_key=KEY),
        transport=httpx.MockTransport(handle), clock=lambda: now[0])
    result = await probe.check()
    assert result.reachable and not result.ready and result.reason == "model_engine_initializing"
    ready[0] = True
    assert await probe.check() is result
    assert len(requests) == 2
    now[0] = 5
    result = await probe.check()
    assert result.ready and result.reason == "model_engine_ready"
    assert len(requests) == 4
    assert KEY.get_secret_value() not in repr(result)


@pytest.mark.asyncio
@pytest.mark.parametrize("status,payload", [
    (200, capabilities(engine_ready=False)),
    (200, capabilities(engine_ready="true")),
    (200, capabilities(engine_ready=1)),
    (200, capabilities(engine_ready=None)),
    (200, capabilities(protocol="other-protocol")),
    (200, capabilities(epoch="z" * 32)),
    (200, capabilities(epoch="a" * 31)),
    (200, capabilities(epoch=123)),
    (200, []),
    (200, None),
    (401, capabilities()),
    (302, capabilities()),
    (503, capabilities()),
    (503, capabilities(engine_ready=False, error="engine_unavailable")),
])
async def test_inventory_success_does_not_hide_invalid_or_unavailable_engine(status, payload):
    paths = []

    def handle(request):
        paths.append(request.url.path)
        if request.url.path == "/v1/models":
            return httpx.Response(200, json={"data": [{"id": "default_model"}]})
        return httpx.Response(status, text=json.dumps(payload), headers={"Location": "http://external.invalid/control"})

    probe = ReadinessProbe(settings(mlx_url="http://127.0.0.1:8080", mlx_control_key=KEY), transport=httpx.MockTransport(handle))
    result = await probe.check()
    assert result.reachable and not result.ready and result.reason == "model_engine_unavailable"
    assert paths == ["/v1/models", "/roro/capabilities"]


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["timeout", "connection", "malformed"])
async def test_capabilities_transport_and_json_errors_fail_closed(failure):
    def handle(request):
        if request.url.path == "/v1/models":
            return httpx.Response(200, json={"data": [{"id": "default_model"}]})
        if failure == "malformed":
            return httpx.Response(200, text="invalid JSON")
        raise (httpx.ReadTimeout if failure == "timeout" else httpx.ConnectError)("synthetic failure", request=request)

    probe = ReadinessProbe(settings(mlx_url="http://localhost:8080", mlx_control_key=KEY), transport=httpx.MockTransport(handle))
    result = await probe.check()
    assert result.reachable and not result.ready and result.reason == "model_engine_unavailable"


@pytest.mark.asyncio
async def test_engine_probe_does_not_send_secret_to_an_unvalidated_origin():
    paths = []

    def handle(request):
        assert "X-Roro-Model-Control" not in request.headers
        paths.append(request.url.path)
        return httpx.Response(200, json={"data": [{"id": "default_model"}]})

    probe = ReadinessProbe(settings(mlx_control_key=KEY), transport=httpx.MockTransport(handle))
    result = await probe.check()
    assert not result.ready and result.reason == "model_engine_unavailable"
    assert paths == ["/v1/models"]


@pytest.mark.asyncio
async def test_missing_inventory_skips_engine_control_even_with_key():
    paths = []

    def handle(request):
        paths.append(request.url.path)
        return httpx.Response(200, json={"data": []})

    probe = ReadinessProbe(settings(mlx_url="http://127.0.0.1:8080", mlx_control_key=KEY), transport=httpx.MockTransport(handle))
    result = await probe.check()
    assert not result.ready and result.reason == "model_not_advertised"
    assert paths == ["/v1/models"]
