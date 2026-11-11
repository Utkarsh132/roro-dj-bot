"""Loopback-only MLX serving adapter with authenticated, acknowledged Stop.

It imports the installed pinned serving implementation; weights, adapters,
sampling, token limits, prompt cache, prefill and concurrency arguments remain
unchanged. Never install this into the public website container. No server is
started by importing this file. See the tests before changing native hooks.
"""
from __future__ import annotations

import argparse
from io import BytesIO
import hashlib
import hmac
import json
import os
from pathlib import Path
from queue import Queue
import stat
import sys
import threading
from uuid import UUID

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.services.generation_control import GenerationControl, ControlBusy

NATIVE_HASHES = {
    "server.py": "57392576de114af80ede723976b9dd156dc234f856b9943b8b44b8b78bc27f79",
    "generate.py": "4a3bf57f5679dac73791f069268866ab5b9336e58582d436b31133984e4b6971",
}


class GenerationInterrupted(Exception):
    pass


def install_control(server, mx, key):
    control = GenerationControl()
    local = threading.local()
    native_generator, native_batch = server.ResponseGenerator, server.BatchGenerator
    native_http, native_stream = server._run_http_server, server.stream_generate

    class ObservedQueue(Queue):
        def __init__(self, entry):
            super().__init__()
            self.entry = entry
            entry.queue = self

        def put(self, item, *args, **kwargs):
            if isinstance(item, server.GenerationContext):
                control.bind_context(self.entry, item)
                local.engine_entry = self.entry
            elif (item is None or isinstance(item, Exception)) and not self.entry.done.is_set():
                self.entry.pending = True
                self.entry.failed = self.entry.failed or (isinstance(item, Exception) and not isinstance(item, GenerationInterrupted))
            return super().put(item, *args, **kwargs)

    class ControlledBatch(native_batch):
        def insert_segments(self, *args, **kwargs):
            uids = super().insert_segments(*args, **kwargs)
            entry = getattr(local, "engine_entry", None)
            if entry is None or len(uids) != 1:
                raise RuntimeError("Controlled serving requires one owned generation")
            entry.batch, entry.uid = self, uids[0]
            return uids

        def remove(self, uids, *args, **kwargs):
            result = super().remove(uids, *args, **kwargs)
            control.removed(self, uids)
            return result

    class ControlledGenerator(native_generator):
        def _generate(self):
            control.engine_thread = threading.get_ident()
            try:
                return super()._generate()
            finally:
                # A dead/stopped engine must never retain a ready signal.
                control.engine_ready.clear()

        def _next_request(self, timeout=None):
            if not control.engine_ready.is_set():
                # Native _generate reaches this method only after loading the
                # default model. Synchronize its actual device stream before
                # exposing scheduling readiness; a failed barrier stays closed.
                if threading.get_ident() != control.engine_thread or not self.generation_available():
                    raise RuntimeError("Only a live generation engine can declare readiness")
                mx.synchronize(mx.default_stream(mx.default_device()))
                control.mark_engine_ready()
            for entry in control.pending():
                stream = entry.batch.stream if entry.batch is not None else mx.default_stream(mx.default_device())
                control.acknowledge(entry, lambda: mx.synchronize(stream))
            request = super()._next_request(timeout)
            if request is not None:
                queue, _, _ = request
                entry = queue.entry
                if entry.cancelled.is_set():
                    entry.pending = True
                    queue.put(GenerationInterrupted("Generation stopped before preparation"))
                    control.acknowledge(entry, lambda: mx.synchronize(mx.default_stream(mx.default_device())))
                    return None
            return request

        def _serve_single(self, request, stream):
            entry = request[0].entry
            local.engine_entry = entry
            try:
                return super()._serve_single(request, stream)
            finally:
                entry.pending = True
                control.acknowledge(entry, lambda: mx.synchronize(stream))
                local.engine_entry = None

        def generate(self, request, generation_args, progress_callback=None):
            entry = getattr(local, "http_entry", None)
            if entry is None or not self.generation_available():
                raise RuntimeError("An authenticated generation owner is required")
            responses = ObservedQueue(entry)
            entry.queued = True
            self.requests.put((responses, request, generation_args))
            def inner():
                while True:
                    response = self._await_response(responses)
                    if response is None:
                        return
                    if isinstance(response, Exception):
                        raise response
                    if isinstance(response, tuple):
                        if progress_callback is not None:
                            progress_callback(*response)
                        continue
                    yield response
            context = self._await_response(responses)
            if isinstance(context, Exception):
                raise context
            return context, inner()

    def cancellable_single(*args, **kwargs):
        callback = kwargs.get("prompt_progress_callback")
        entry = getattr(local, "engine_entry", None)
        def progress(*values):
            if entry is not None and entry.cancelled.is_set():
                raise GenerationInterrupted("Generation stopped during preparation")
            if callback is not None:
                callback(*values)
        kwargs["prompt_progress_callback"] = progress
        yield from native_stream(*args, **kwargs)

    class ControlledHandler(server.APIHandler):
        def _authorized(self):
            return not self.headers.get("Origin") and hmac.compare_digest(
                self.headers.get("X-Roro-Model-Control", ""), key)

        def _reply(self, status, payload):
            body = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.close_connection = True
            self.end_headers()
            self.wfile.write(body)

        def _set_cors_headers(self):
            # The model transport is server-to-server; browsers get no grant.
            pass

        def _set_stream_headers(self, *args, **kwargs):
            super()._set_stream_headers(*args, **kwargs)
            entry = getattr(local, "http_entry", None)
            if entry is not None:
                self.send_header("X-Roro-Control-Epoch", control.epoch)
                self.send_header("X-Roro-Generation-ID", entry.id)

        def do_GET(self):
            if self.path == "/roro/capabilities":
                if not self._authorized():
                    return self._reply(401, {"error": "control_auth_required"})
                available = self.response_generator.generation_available()
                ready = available and control.engine_ready.is_set()
                payload = {"protocol": "roro-generation-control-v1", "epoch": control.epoch,
                           "engine_ready": ready}
                if not ready:
                    payload["error"] = "engine_initializing" if available else "engine_unavailable"
                return self._reply(200 if ready else 503, payload)
            prefix = "/roro/generations/"
            if self.path.startswith(prefix):
                if not self._authorized():
                    return self._reply(401, {"error": "control_auth_required"})
                entry = control.get(self.path[len(prefix):])
                if entry is None:
                    return self._reply(404, {"error": "generation_not_found"})
                if not self.response_generator.generation_available() and not entry.done.is_set():
                    return self._reply(503, {**control.snapshot(entry), "error": "engine_unavailable",
                                             "engine_ready": False})
                return self._reply(200, control.snapshot(entry))
            return super().do_GET()

        def do_POST(self):
            prefix = "/roro/cancel/"
            if not self._authorized():
                return self._reply(401, {"error": "control_auth_required"})
            if self.path.startswith(prefix):
                entry = control.get(self.path[len(prefix):])
                if entry is None:
                    return self._reply(404, {"error": "generation_not_found"})
                control.cancel(entry)
                return self._reply(200, control.snapshot(entry))
            if self.path not in {"/v1/chat/completions", "/v1/completions", "/chat/completions"}:
                return self._reply(404, {"error": "not_found"})
            if not self.response_generator.generation_available() or not control.engine_ready.is_set():
                return self._reply(503, {"error": "engine_not_ready", "engine_ready": False})
            try:
                identifier = str(UUID(self.headers.get("X-Roro-Generation-ID", "")))
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 65536:
                    raise ValueError
                self.connection.settimeout(15)
                raw = self.rfile.read(size)
                body = json.loads(raw)
                if not isinstance(body, dict) or body.get("model") != "default_model" or body.get("adapters") or body.get("draft_model"):
                    raise ValueError
                entry = control.claim(identifier)
            except ControlBusy:
                return self._reply(429, {"error": "generation_busy"})
            except (ValueError, OSError):
                return self._reply(400, {"error": "invalid_generation_request"})
            # Parse once before the native handler: malformed private input is
            # never echoed by its legacy JSON error logger.
            original = self.rfile
            self.rfile = BytesIO(raw)
            local.http_entry = entry
            try:
                return super().do_POST()
            finally:
                self.rfile = original
                local.http_entry = None
                if not entry.queued:
                    entry.failed = True
                    control.acknowledge(entry, lambda: None, no_work=True)

    def run_http(host, port, generator, *args, **kwargs):
        if host not in {"127.0.0.1", "localhost", "::1"}:
            raise RuntimeError("Controlled model serving must remain on loopback")
        kwargs["handler_class"] = ControlledHandler
        return native_http(host, port, generator, *args, **kwargs)

    server.ResponseGenerator = ControlledGenerator
    server.BatchGenerator = ControlledBatch
    server.stream_generate = cancellable_single
    server._run_http_server = run_http
    return control


def main():
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--control-key-file", required=True)
    own, remaining = parser.parse_known_args()
    file = Path(own.control_key_file)
    if file.is_symlink() or stat.S_IMODE(file.stat().st_mode) != 0o600 or file.stat().st_uid != os.getuid():
        raise RuntimeError("A private owner-only control key file is required")
    key = file.read_text().strip()
    if len(key) < 32 or any(c.isspace() for c in key):
        raise RuntimeError("A strong private control key is required")
    from mlx_lm import server
    import mlx.core as mx
    for name, expected in NATIVE_HASHES.items():
        file = Path(server.__file__).parent / name
        if hashlib.sha256(file.read_bytes()).hexdigest() != expected:
            raise RuntimeError("Installed MLX serving source requires a fresh compatibility review")
    if mx.distributed.init().size() != 1:
        raise RuntimeError("This adapter supports only the reviewed single-host engine")
    install_control(server, mx, key)
    sys.argv = [sys.argv[0], *remaining]
    server.main()


if __name__ == "__main__":
    main()
