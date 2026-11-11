import asyncio
import threading
from types import SimpleNamespace

import httpx
import pytest

from app.middleware.request_limits import RequestBodyLimitMiddleware
from app.services.admission import (AdmissionController, ReadinessProbe, RequestLimitError,
                                    SlidingWindowLimiter, WorkDeadlineExceeded)


def settings(**overrides):
    values = dict(global_max_inflight=1, user_max_inflight=1, expensive_request_timeout_seconds=120,
                  user_requests_per_minute=20, login_attempts_per_minute=6, limiter_max_identities=32,
                  json_body_limit_bytes=64, max_upload_mb=1, multipart_overhead_bytes=16, body_read_timeout_seconds=15,
                  readiness_cache_seconds=5, readiness_probe_timeout_seconds=2, model_provider="mlx",
                  model_name="test-model", mlx_url="http://provider.invalid", ollama_url="http://ollama.invalid")
    return SimpleNamespace(**(values | overrides))


def test_rate_is_per_user_and_window_recovers():
    now = [0.0]
    limiter = SlidingWindowLimiter(2, clock=lambda: now[0])
    limiter.consume("a")
    limiter.consume("a")
    limiter.consume("b")
    with pytest.raises(RequestLimitError) as caught:
        limiter.consume("a")
    assert (caught.value.status_code, caught.value.code, caught.value.retry_after) == (429, "rate_limited", 60)
    now[0] = 60
    limiter.consume("a")
    assert len(limiter._identities["a"]) == 1


def test_limiter_identity_churn_cannot_evict_active_limits():
    now = [0.0]
    limiter = SlidingWindowLimiter(1, max_identities=2, clock=lambda: now[0])
    limiter.consume("a")
    limiter.consume("b")
    with pytest.raises(RequestLimitError) as caught:
        limiter.consume("c")
    assert caught.value.code == "limiter_capacity"
    assert len(limiter._identities) == 2
    with pytest.raises(RequestLimitError) as caught:
        limiter.consume("a")
    assert caught.value.status_code == 429
    now[0] = 60
    limiter.consume("c")
    assert list(limiter._identities) == ["c"]


def test_login_budget_is_distinct_and_pre_hash_hook():
    controller = AdmissionController(settings())
    for _ in range(6):
        controller.consume_login("127.0.0.1")
    with pytest.raises(RequestLimitError) as caught:
        controller.consume_login("127.0.0.1")
    assert caught.value.code == "rate_limited"
    controller.consume_rate("same-account")
    controller.consume_login("127.0.0.2")


def test_login_hash_admission_is_independent_and_has_no_queue():
    controller = AdmissionController(settings())
    model = controller.acquire("user")
    first = controller.acquire_login()
    second = controller.acquire_login()
    with pytest.raises(RequestLimitError) as caught:
        controller.acquire_login()
    assert caught.value.code == "login_busy" and caught.value.status_code == 503
    assert controller.login_capacity() == {"active": 2, "limit": 2, "queue_limit": 0}
    first.release()
    first.release()
    second.release()
    model.release()
    assert controller.login_capacity()["active"] == 0


@pytest.mark.asyncio
async def test_cancelled_login_holds_hash_permit_until_cpu_finishes():
    controller = AdmissionController(settings(login_max_inflight=1))
    started = threading.Event()
    finish = threading.Event()

    def hash_password():
        started.set()
        finish.wait(timeout=2)
        return "synthetic-hash"

    async def login():
        async with controller.acquire_login() as permit:
            return await permit.run_hash(hash_password)

    task = asyncio.create_task(login())
    while not started.is_set():
        await asyncio.sleep(0.001)
    task.cancel()
    await asyncio.sleep(0.001)
    assert not task.done()
    with pytest.raises(RequestLimitError):
        controller.acquire_login()
    finish.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert controller.login_capacity()["active"] == 0


def test_zero_queue_immediate_reject_per_user_and_global_then_recover():
    controller = AdmissionController(settings())
    first = controller.acquire("a")
    assert controller.capacity()["available"] == 0
    for user, status, code in [("a", 429, "per_user_busy"), ("b", 503, "server_busy")]:
        with pytest.raises(RequestLimitError) as caught:
            controller.acquire(user)
        assert (caught.value.status_code, caught.value.code) == (status, code)
        assert caught.value.retry_after > 0
    assert controller.capacity()["queue_depth"] == controller.capacity()["queue_limit"] == 0
    first.release()
    first.release()
    assert controller.capacity()["active"] == 0
    controller.acquire("b").release()


@pytest.mark.asyncio
async def test_permit_released_on_failure_and_after_timeout():
    controller = AdmissionController(settings(expensive_request_timeout_seconds=0.01))
    with pytest.raises(ValueError):
        async with controller.acquire("a"):
            raise ValueError("failure")
    assert controller.capacity()["active"] == 0
    with pytest.raises(WorkDeadlineExceeded) as caught:
        async with controller.acquire("a"):
            await asyncio.sleep(0.1)
    assert caught.value.status_code == 504
    assert controller.capacity()["active"] == 0
    controller.acquire("b").release()


@pytest.mark.asyncio
async def test_cancel_propagates_and_releases_permit():
    controller = AdmissionController(settings())
    started = asyncio.Event()

    async def generation():
        async with controller.acquire("a"):
            started.set()
            await asyncio.Event().wait()

    task = asyncio.create_task(generation())
    await started.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert controller.capacity()["active"] == 0
    controller.acquire("a").release()


async def body_request(chunks, *, headers=(), path="/api/v1/chat", limits=None, disconnect=False, method="POST"):
    ran = []
    sent = []
    queue = [{"type": "http.request", "body": chunk, "more_body": index < len(chunks) - 1}
             for index, chunk in enumerate(chunks)]
    if disconnect:
        queue = [{"type": "http.disconnect"}]

    async def receive():
        return queue.pop(0)

    async def endpoint(scope, receive, send):
        ran.append((await receive())["body"])
        await send({"type": "http.response.start", "status": 200, "headers": []})

    async def send(message):
        sent.append(message)

    middleware = RequestBodyLimitMiddleware(endpoint, limits or settings())
    await middleware({"type": "http", "method": method, "path": path, "headers": headers}, receive, send)
    return ran, sent


@pytest.mark.asyncio
async def test_content_length_fast_rejection_does_not_read_or_run_endpoint():
    ran, sent = await body_request([], headers=[(b"content-length", b"65")])
    assert ran == []
    assert sent[0]["status"] == 413
    assert b"request_too_large" in sent[1]["body"]


@pytest.mark.asyncio
@pytest.mark.parametrize("headers", [[], [(b"content-length", b"1")]])
async def test_chunked_and_lying_length_rejected_before_endpoint(headers):
    ran, sent = await body_request([b"a" * 40, b"b" * 25], headers=headers)
    assert ran == []
    assert sent[0]["status"] == 413


@pytest.mark.asyncio
async def test_exact_body_bound_replayed_once():
    ran, sent = await body_request([b"a" * 32, b"b" * 32])
    assert ran == [b"a" * 32 + b"b" * 32]
    assert sent[0]["status"] == 200


@pytest.mark.asyncio
@pytest.mark.parametrize("headers", [[(b"content-length", b"-1")], [(b"content-length", b"abc")],
                                     [(b"content-length", b"2"), (b"content-length", b"2")]])
async def test_invalid_length_rejected(headers):
    ran, sent = await body_request([], headers=headers)
    assert ran == []
    assert sent[0]["status"] == 400


@pytest.mark.asyncio
async def test_upload_allowance_is_bounded_and_not_applied_to_other_paths():
    upload_settings = settings(max_upload_mb=0, multipart_overhead_bytes=100)
    multipart = [(b"content-type", b"multipart/form-data; boundary=x")]
    assert (await body_request([b"a" * 100], headers=multipart, path="/api/v1/audio/analyze", limits=upload_settings))[1][0]["status"] == 200
    assert (await body_request([b"a" * 101], headers=multipart, path="/api/v1/audio/analyze", limits=upload_settings))[1][0]["status"] == 413
    assert (await body_request([b"a" * 65], headers=multipart, limits=upload_settings))[1][0]["status"] == 413


@pytest.mark.asyncio
async def test_disconnect_during_body_never_starts_work():
    ran, sent = await body_request([], disconnect=True)
    assert ran == sent == []


@pytest.mark.asyncio
async def test_get_body_is_subject_to_same_total_body_boundary():
    ran, sent = await body_request([b"a" * 65], method="GET")
    assert ran == [] and sent[0]["status"] == 413


@pytest.mark.asyncio
async def test_incomplete_body_deadline_is_408_before_endpoint_work():
    ran, sent = [], []

    async def receive():
        await asyncio.Event().wait()

    async def endpoint(scope, receive, send):
        ran.append(True)

    async def send(message):
        sent.append(message)

    middleware = RequestBodyLimitMiddleware(endpoint, settings(body_read_timeout_seconds=0.005))
    await middleware({"type": "http", "method": "POST", "path": "/api/v1/chat", "headers": []}, receive, send)
    assert ran == [] and sent[0]["status"] == 408
    assert b"body_timeout" in sent[1]["body"]


@pytest.mark.asyncio
async def test_readiness_inventory_is_cached_without_generation():
    calls = []
    now = [0.0]

    def transport(request):
        calls.append(request)
        return httpx.Response(200, json={"data": [{"id": "default_model"}]})

    probe = ReadinessProbe(settings(), transport=httpx.MockTransport(transport), clock=lambda: now[0])
    assert (await probe.check()).ready
    assert (await probe.check()).ready
    assert len(calls) == 1
    assert calls[0].method == "GET" and calls[0].url.path == "/v1/models"
    now[0] = 5
    await probe.check()
    assert len(calls) == 2


@pytest.mark.asyncio
async def test_readiness_unavailable_and_recovery_after_ttl():
    now = [0.0]
    available = [False]

    def transport(request):
        if not available[0]:
            raise httpx.ConnectError("offline", request=request)
        return httpx.Response(200, json={"data": [{"id": "default_model"}]})

    probe = ReadinessProbe(settings(), transport=httpx.MockTransport(transport), clock=lambda: now[0])
    first = await probe.check()
    assert not first.reachable and not first.ready
    available[0] = True
    assert not (await probe.check()).ready
    now[0] = 5
    assert (await probe.check()).ready


@pytest.mark.asyncio
async def test_ollama_readiness_checks_configured_model():
    probe = ReadinessProbe(settings(model_provider="ollama"), transport=httpx.MockTransport(
        lambda request: httpx.Response(200, json={"models": [{"name": "different-model"}]})))
    result = await probe.check()
    assert result.reachable and not result.ready


@pytest.mark.asyncio
@pytest.mark.parametrize("response", [httpx.Response(503), httpx.Response(200, text="bad JSON")])
async def test_reachable_inventory_failure_is_not_a_ready_model(response):
    probe = ReadinessProbe(settings(), transport=httpx.MockTransport(lambda request: response))
    result = await probe.check()
    assert result.reachable and not result.ready
