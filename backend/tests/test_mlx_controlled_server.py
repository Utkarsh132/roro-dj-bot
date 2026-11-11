"""Serving-hook HTTP/engine tests; no MLX import, model, GPU or external service."""
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from queue import Queue, Empty
from threading import Event, Thread, get_ident
from types import SimpleNamespace
from uuid import uuid4
import json

import httpx
import pytest

from scripts.mlx_controlled_server import install_control

KEY = "synthetic-serving-control-key-" + "x" * 32


def fake_server(synchronize, *, startup_synchronize=None, native_engine=None,
                native_single=None, native_stream=None):
    class Context:
        _should_stop = False
        def stop(self): self._should_stop = True
    class Generator:
        def __init__(self): self.requests, self.available = Queue(), True
        def generation_available(self): return self.available
        def _generate(self):
            if native_engine is not None: native_engine(self)
        def _serve_single(self, request, stream):
            if native_single is not None: return native_single(self, request, stream)
        def _next_request(self, timeout=None):
            try: return self.requests.get(timeout=timeout or .01)
            except Empty: return None
        def _await_response(self, queue): return queue.get(timeout=3)
    class Batch:
        stream = "synthetic-device-stream"
        def __init__(self): self.uids = set()
        def insert_segments(self): self.uids.add(7); return (7,)
        def _find_uids(self, values): return {uid: (2, 0) for uid in values if uid in self.uids}
        def remove(self, values): self.uids.difference_update(values)
    class Handler(BaseHTTPRequestHandler):
        def __init__(self, generator, *args, **kwargs):
            self.response_generator = generator
            super().__init__(*args, **kwargs)
        def log_message(self, *args): pass
        def _set_stream_headers(self):
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
        def do_POST(self):
            json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            context, output = self.response_generator.generate(None, None)
            self._set_stream_headers(); self.end_headers()
            try:
                for chunk in output:
                    self.wfile.write(str(chunk).encode()); self.wfile.flush()
            finally:
                context.stop()
        def do_GET(self): self.send_error(404)
    handlers = {}
    def run_http(host, port, generator, **kwargs): handlers.update(kwargs)
    module = SimpleNamespace(ResponseGenerator=Generator, BatchGenerator=Batch, GenerationContext=Context,
        APIHandler=Handler, _run_http_server=run_http,
        stream_generate=native_stream or (lambda **_: iter(())))
    def synchronized(stream):
        if stream == "startup-stream":
            if startup_synchronize is not None: startup_synchronize(stream)
        else:
            synchronize(stream)
    mx = SimpleNamespace(synchronize=synchronized, default_device=lambda: "device", default_stream=lambda _: "startup-stream")
    control = install_control(module, mx, KEY)
    generator = module.ResponseGenerator()
    module._run_http_server("127.0.0.1", 0, generator)
    handler = handlers["handler_class"]
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), lambda *args: handler(generator, *args))
    return module, control, generator, httpd


def test_cancellation_ack_requires_native_uid_removal_and_engine_sync():
    started, allow_remove, sync_entered, allow_sync = Event(), Event(), Event(), Event()
    engine_done, failure = Event(), []
    def synchronize(stream):
        assert stream == "synthetic-device-stream"
        sync_entered.set()
        assert allow_sync.wait(3)
    module, control, generator, httpd = fake_server(synchronize)
    serving = Thread(target=httpd.serve_forever, daemon=True); serving.start()
    def engine():
        try:
            control.engine_thread = get_ident()
            request = None
            while request is None: request = generator._next_request(.01)
            queue = request[0]
            context = module.GenerationContext()
            queue.put(context)
            batch = module.BatchGenerator(); batch.insert_segments()
            queue.put("old draft")
            started.set()
            assert allow_remove.wait(3)
            assert context._should_stop
            batch.remove([7])
            # The next native scheduling boundary acknowledges AFTER cache/
            # UID cleanup; merely setting ctx.stop() cannot release admission.
            generator._next_request(.01)
        except Exception as exc: failure.append(type(exc).__name__)
        finally: engine_done.set()
    engine_thread = Thread(target=engine, daemon=True); engine_thread.start()
    base = f"http://127.0.0.1:{httpd.server_port}"
    identifier = str(uuid4())
    headers = {"X-Roro-Model-Control": KEY, "X-Roro-Generation-ID": identifier}
    try:
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(httpx.post, base + "/v1/chat/completions", headers=headers,
                                 json={"model": "default_model"}, timeout=5, trust_env=False)
            assert started.wait(2)
            denied = httpx.post(base + "/roro/cancel/" + identifier, timeout=2, trust_env=False)
            assert denied.status_code == 401
            cancel = httpx.post(base + "/roro/cancel/" + identifier, headers=headers, timeout=2, trust_env=False)
            assert cancel.json()["state"] == "stopping" and not cancel.json()["completion_confirmed"]
            assert not sync_entered.is_set()
            busy = httpx.post(base + "/v1/chat/completions", headers={**headers,"X-Roro-Generation-ID":str(uuid4())},
                              json={"model":"default_model"}, timeout=2, trust_env=False)
            assert busy.status_code == 429
            allow_remove.set()
            assert sync_entered.wait(2)
            pending = httpx.get(base + "/roro/generations/" + identifier, headers=headers, timeout=2, trust_env=False)
            assert not pending.json()["completion_confirmed"] and not future.done()
            allow_sync.set()
            assert engine_done.wait(2) and not failure
            complete = httpx.get(base + "/roro/generations/" + identifier, headers=headers, timeout=2, trust_env=False)
            assert complete.json()["completion_confirmed"] and complete.json()["state"] == "stopped"
            assert future.result(2).content == b"old draft"
    finally:
        allow_remove.set(); allow_sync.set()
        httpd.shutdown(); httpd.server_close(); serving.join(2); engine_thread.join(2)


def test_control_auth_and_malformed_body_never_expose_private_input():
    module, control, generator, httpd = fake_server(lambda _: None)
    thread = Thread(target=httpd.serve_forever, daemon=True); thread.start()
    base = f"http://127.0.0.1:{httpd.server_port}"
    headers = {"X-Roro-Model-Control": KEY, "X-Roro-Generation-ID": str(uuid4())}
    try:
        assert httpx.get(base+'/roro/capabilities',trust_env=False).status_code == 401
        assert httpx.get(base+'/roro/capabilities',headers={**headers,"Origin":"http://untrusted.invalid"},trust_env=False).status_code == 401
        control.engine_thread = get_ident()
        generator._next_request(.01)
        response = httpx.post(base+'/v1/chat/completions',headers=headers,content=b'private-invalid-json',trust_env=False)
        assert response.status_code == 400 and 'private-invalid-json' not in response.text
        response = httpx.get(base+'/roro/capabilities',headers=headers,trust_env=False)
        assert response.json()['protocol'] == 'roro-generation-control-v1'
        assert response.json()['engine_ready'] is True
        with pytest.raises(RuntimeError): module._run_http_server('0.0.0.0',8080,generator)
    finally:
        httpd.shutdown();httpd.server_close();thread.join(2)


def test_capabilities_and_model_posts_wait_for_loading_and_device_barrier_then_close_on_exit():
    loading, finish_load, sync_entered, finish_sync = Event(), Event(), Event(), Event()
    scheduler_ready, allow_exit, engine_ended, failures = Event(), Event(), Event(), []
    def native_engine(generator):
        loading.set()
        assert finish_load.wait(3)
        generator._next_request(.01)
        scheduler_ready.set()
        assert allow_exit.wait(3)
    def initial_sync(stream):
        assert stream == "startup-stream"
        sync_entered.set()
        assert finish_sync.wait(3)
    module, control, generator, httpd = fake_server(lambda _: None, startup_synchronize=initial_sync,
                                                   native_engine=native_engine)
    serving = Thread(target=httpd.serve_forever, daemon=True); serving.start()
    def run_engine():
        try: generator._generate()
        except Exception as exc: failures.append(type(exc).__name__)
        finally:
            generator.available = False
            engine_ended.set()
    engine = Thread(target=run_engine, daemon=True); engine.start()
    base = f"http://127.0.0.1:{httpd.server_port}"
    headers = {"X-Roro-Model-Control": KEY, "X-Roro-Generation-ID": str(uuid4())}
    def refused():
        result = httpx.get(base + "/roro/capabilities", headers=headers, timeout=2, trust_env=False)
        assert result.status_code == 503 and result.json()["engine_ready"] is False
        result = httpx.post(base + "/v1/chat/completions", headers=headers,
                            json={"model": "default_model"}, timeout=2, trust_env=False)
        assert result.status_code == 503 and result.json()["error"] == "engine_not_ready"
        assert not control._entries
    try:
        assert loading.wait(2)
        refused()
        assert not sync_entered.is_set()
        finish_load.set()
        assert sync_entered.wait(2)
        refused()
        assert not control.engine_ready.is_set()
        finish_sync.set()
        assert scheduler_ready.wait(2)
        result = httpx.get(base + "/roro/capabilities", headers=headers, timeout=2, trust_env=False)
        assert result.status_code == 200 and result.json()["engine_ready"] is True
        # Existing completion/status truth remains queryable after the engine
        # exits; a pending request never acquires a false completion proof.
        completed = control.claim(uuid4())
        control.acknowledge(completed, lambda: None, no_work=True)
        pending = control.claim(uuid4())
        allow_exit.set()
        assert engine_ended.wait(2) and not failures
        assert not control.engine_ready.is_set()
        result = httpx.get(base + "/roro/capabilities", headers=headers, timeout=2, trust_env=False)
        assert result.status_code == 503 and result.json()["engine_ready"] is False
        result = httpx.post(base + "/v1/chat/completions", headers=headers,
                            json={"model": "default_model"}, timeout=2, trust_env=False)
        assert result.status_code == 503 and len(control._entries) == 2
        result = httpx.get(base + "/roro/generations/" + completed.id, headers=headers, timeout=2, trust_env=False)
        assert result.status_code == 200 and result.json()["completion_confirmed"] is True
        result = httpx.get(base + "/roro/generations/" + pending.id, headers=headers, timeout=2, trust_env=False)
        assert result.status_code == 503 and result.json()["completion_confirmed"] is False
        result = httpx.post(base + "/roro/cancel/" + pending.id, headers=headers, timeout=2, trust_env=False)
        assert result.status_code == 200 and result.json()["state"] == "stopping"
        assert not result.json()["completion_confirmed"]
    finally:
        finish_load.set(); finish_sync.set(); allow_exit.set()
        httpd.shutdown(); httpd.server_close(); serving.join(2); engine.join(2)


def test_failed_initial_device_barrier_never_marks_engine_ready_or_admits_generation():
    def failed_sync(_): raise RuntimeError("synthetic initial device synchronization failure")
    _, control, generator, httpd = fake_server(lambda _: None, startup_synchronize=failed_sync)
    serving = Thread(target=httpd.serve_forever, daemon=True); serving.start()
    base = f"http://127.0.0.1:{httpd.server_port}"
    headers = {"X-Roro-Model-Control": KEY, "X-Roro-Generation-ID": str(uuid4())}
    try:
        control.engine_thread = get_ident()
        with pytest.raises(RuntimeError, match="initial device"):
            generator._next_request(.01)
        assert not control.engine_ready.is_set()
        result = httpx.get(base + "/roro/capabilities", headers=headers, timeout=2, trust_env=False)
        assert result.status_code == 503 and result.json()["engine_ready"] is False
        result = httpx.post(base + "/v1/chat/completions", headers=headers,
                            json={"model": "default_model"}, timeout=2, trust_env=False)
        assert result.status_code == 503 and not control._entries
    finally:
        httpd.shutdown(); httpd.server_close(); serving.join(2)


def test_cancel_before_context_never_reaches_native_preparation_and_still_waits_for_sync():
    sync_started, allow_sync, engine_ended = Event(), Event(), Event()
    failures = []
    def synchronize(stream):
        assert stream == "startup-stream"
        sync_started.set()
        assert allow_sync.wait(3)
    module, control, generator, httpd = fake_server(lambda _: None,
        startup_synchronize=synchronize)
    # Readiness was established earlier; this barrier is for this owned queued
    # request, not startup. No context or model batch is created by this test.
    control.engine_ready.set()
    entry = control.claim(uuid4())
    queue = Queue(); queue.entry = entry
    entry.queue, entry.queued = queue, True
    generator.requests.put((queue, "synthetic-private-input", None))
    control.cancel(entry)
    def engine():
        control.engine_thread = get_ident()
        try:
            assert generator._next_request(.01) is None
        except Exception as exc: failures.append(type(exc).__name__)
        finally: engine_ended.set()
    thread = Thread(target=engine, daemon=True); thread.start()
    try:
        assert sync_started.wait(2)
        assert entry.context is None and entry.batch is None
        assert not control.snapshot(entry)["completion_confirmed"]
        assert isinstance(queue.get(timeout=1), Exception)
        assert queue.empty()
        allow_sync.set()
        assert engine_ended.wait(2) and not failures
        assert control.snapshot(entry)["state"] == "stopped"
        assert queue.get(timeout=1) is None
        assert entry.queue is None
        control.cancel(entry)
        assert control.snapshot(entry)["completion_confirmed"]
    finally:
        allow_sync.set(); thread.join(2); httpd.server_close()


def test_natural_finish_is_not_acknowledged_until_cache_handling_and_device_sync_complete():
    output_ended, cache_finished, sync_started, allow_sync, engine_ended = [Event() for _ in range(5)]
    failures = []
    def synchronize(stream):
        assert stream == "synthetic-device-stream"
        sync_started.set()
        assert allow_sync.wait(3)
    module, control, generator, httpd = fake_server(synchronize)
    entry = control.claim(uuid4())
    # This queue models native terminal output before prompt-cache insertion
    # finishes. Stream EOF alone is intentionally insufficient completion proof.
    queue = Queue(); queue.entry = entry
    entry.queue, entry.queued = queue, True
    def engine():
        control.engine_thread = get_ident()
        try:
            context = module.GenerationContext()
            control.bind_context(entry, context)
            batch = module.BatchGenerator()
            batch.uids.add(7)
            entry.batch, entry.uid = batch, 7
            queue.put("synthetic-answer"); queue.put(None)
            entry.pending = True
            # Native BatchGenerator.next removes finished UIDs internally.
            batch.uids.remove(7)
            output_ended.set()
            assert cache_finished.wait(3)
            generator._next_request(.01)
        except Exception as exc: failures.append(type(exc).__name__)
        finally: engine_ended.set()
    thread = Thread(target=engine, daemon=True); thread.start()
    try:
        assert output_ended.wait(2)
        assert queue.get(timeout=1) == "synthetic-answer" and queue.get(timeout=1) is None
        assert not sync_started.is_set() and not entry.done.is_set()
        cache_finished.set()
        assert sync_started.wait(2) and not entry.done.is_set()
        allow_sync.set()
        assert engine_ended.wait(2) and not failures
        assert control.snapshot(entry)["state"] == "completed"
        assert control.snapshot(entry)["completion_confirmed"]
        control.cancel(entry)
        assert control.snapshot(entry)["state"] == "completed"
        assert queue.empty()
    finally:
        cache_finished.set(); allow_sync.set(); thread.join(2); httpd.server_close()


def test_single_prefill_cancel_uses_native_cleanup_then_device_fence():
    prefill_started, allow_progress, native_cleanup, sync_started, allow_sync, engine_ended = [Event() for _ in range(6)]
    failures = []
    def native_stream(**kwargs):
        prefill_started.set()
        assert allow_progress.wait(3)
        kwargs["prompt_progress_callback"](512, 1024)
        pytest.fail("Cancelled prefill must not generate another token")
        yield "unreachable"
    def native_single(generator, request, stream):
        queue, _, _ = request
        context = module.GenerationContext()
        control.bind_context(entry, context)
        try:
            list(module.stream_generate(prompt_progress_callback=lambda *_: None))
        except Exception as exc:
            assert type(exc).__name__ == "GenerationInterrupted"
        finally:
            native_cleanup.set()
    def synchronize(stream):
        assert stream == "synthetic-device-stream" and native_cleanup.is_set()
        sync_started.set()
        assert allow_sync.wait(3)
    module, control, generator, httpd = fake_server(synchronize,
        native_single=native_single, native_stream=native_stream)
    entry = control.claim(uuid4())
    queue = Queue(); queue.entry = entry
    entry.queue, entry.queued = queue, True
    def engine():
        control.engine_thread = get_ident()
        try: generator._serve_single((queue, None, None), "synthetic-device-stream")
        except Exception as exc: failures.append(type(exc).__name__)
        finally: engine_ended.set()
    thread = Thread(target=engine, daemon=True); thread.start()
    try:
        assert prefill_started.wait(2)
        control.cancel(entry)
        assert not native_cleanup.is_set() and not entry.done.is_set()
        allow_progress.set()
        assert sync_started.wait(2) and not entry.done.is_set()
        allow_sync.set()
        assert engine_ended.wait(2) and not failures
        assert control.snapshot(entry)["state"] == "stopped"
        assert queue.get(timeout=1) is None and entry.context is entry.queue is None
    finally:
        allow_progress.set(); allow_sync.set(); thread.join(2); httpd.server_close()
