"""Bound request bodies before JSON/multipart parsing or endpoint work.

The bounded pre-read also handles absent/incorrect Content-Length and chunked
uploads. It retains at most the configured limit, then replays the original
body to ASGI. Upload limits include a separately bounded multipart allowance.
"""

import json
import logging
import asyncio
import hashlib
from app.services.request_timing import current_timing


class RequestBodyLimitMiddleware:
    def __init__(self, app, settings):
        self.app = app
        self.settings = settings

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = scope.get("headers", [])
        content_type = next((value.decode("latin-1").lower() for key, value in headers if key.lower() == b"content-type"), "")
        upload_path = scope.get("path")
        is_upload = upload_path in {"/api/v1/audio/analyze", "/api/v1/voice/transcribe"} and content_type.startswith("multipart/form-data")
        upload_limit = (self.settings.voice_max_upload_bytes if upload_path == "/api/v1/voice/transcribe"
                        else self.settings.max_upload_mb * 1024 * 1024)
        limit = upload_limit + self.settings.multipart_overhead_bytes if is_upload else self.settings.json_body_limit_bytes
        lengths = [value for key, value in headers if key.lower() == b"content-length"]
        if lengths:
            try:
                length = int(lengths[0])
                if len(lengths) != 1 or length < 0:
                    raise ValueError
            except ValueError:
                return await self._reject(send, 400, "invalid_body_length", "Invalid request body length.")
            if length > limit:
                return await self._reject(send, 413, "request_too_large", "Request body exceeds the allowed size.")
        timing = current_timing()
        body_started = timing.clock() if timing else None
        body = bytearray()
        oversized = False
        try:
            async with asyncio.timeout(self.settings.body_read_timeout_seconds):
                while True:
                    message = await receive()
                    if message["type"] == "http.disconnect":
                        return
                    if message["type"] != "http.request":
                        continue
                    chunk = message.get("body", b"")
                    if len(body) + len(chunk) > limit:
                        oversized = True
                        break
                    body.extend(chunk)
                    if not message.get("more_body", False):
                        break
        except TimeoutError:
            return await self._reject(send, 408, "body_timeout", "Request body was not received in time.")
        finally:
            # Include disconnects, cancellation and rejected streamed bodies;
            # failed transfers must not disappear from latency measurements.
            if timing:
                timing.record("body_read", timing.clock() - body_started)
        if oversized:
            logging.getLogger(__name__).warning("request.body_rejected path=%s limit=%s", scope.get("path"), limit)
            return await self._reject(send, 413, "request_too_large", "Request body exceeds the allowed size.")
        # Hash the bounded original bytes before JSON/multipart parsing. This
        # lets the website assertion cover uploaded content as well as identity.
        scope.setdefault("state", {})["body_sha256"] = hashlib.sha256(body).hexdigest()
        delivered = False

        async def bounded_receive():
            nonlocal delivered
            if not delivered:
                delivered = True
                return {"type": "http.request", "body": bytes(body), "more_body": False}
            return await receive()

        await self.app(scope, bounded_receive, send)

    @staticmethod
    async def _reject(send, status, code, detail):
        body = json.dumps({"detail": detail, "code": code}).encode()
        await send({"type": "http.response.start", "status": status,
                    "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()),
                                (b"cache-control", b"no-store")]})
        await send({"type": "http.response.body", "body": body})
