"""Private-request entry/transport timings; never inspect response content."""
import asyncio
import logging

from app.services.request_timing import RequestTiming, _current, mark_timing, timing_snapshot

logger = logging.getLogger(__name__)


class RequestTimingMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope.get("path", "").startswith("/api/v1/"):
            return await self.app(scope, receive, send)
        try:
            timing = RequestTiming()
        except Exception:
            # Diagnostics initialization is optional; authorization and the
            # application lifecycle still run normally without a trace.
            return await self.app(scope, receive, send)
        token = _current.set(timing)
        status, outcome = 0, "completed"

        async def observed_send(message):
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
                mark_timing("response_headers")
                # Replace rather than duplicate; do not echo an incoming ID.
                headers = [(key, value) for key, value in message.get("headers", [])
                           if key.lower() != b"x-roro-request-id"]
                message = {**message, "headers": headers + [
                    (b"x-roro-request-id", timing.request_id.encode("ascii"))]}
            elif message["type"] == "http.response.body" and message.get("body"):
                # This can be a progress event and is not useful-answer timing.
                mark_timing("response_first_body")
            await send(message)

        try:
            await self.app(scope, receive, observed_send)
        except asyncio.CancelledError:
            outcome = "cancelled"
            raise
        except BaseException:
            outcome = "failed"
            raise
        finally:
            if outcome == "completed" and status >= 400:
                outcome = "http_error"
            performance = timing_snapshot()
            try:
                performance["api_total_ms"] = timing.elapsed()
            except Exception:
                pass
            try:
                logger.info("api.request_timing", extra={"request_id": timing.request_id,
                    "status": status, "outcome": outcome, "performance": performance})
            except Exception:
                pass
            finally:
                _current.reset(token)
