"""Own provider work until completion, including after logical cancellation.

MLX has no acknowledged cancellation endpoint. Closing its HTTP connection does
not establish that decoding/prefill stopped. A superseded response is discarded
immediately, while this bounded pump drains that same request to its terminal
event. Admission stays occupied until the owner finishes this cleanup.
"""
from __future__ import annotations

import asyncio
import logging
import time
from uuid import uuid4
import httpx

from app.services.exceptions import ProviderError, ProviderTerminatedError
from app.services.request_timing import timing_correlation, timing_stage

logger = logging.getLogger(__name__)


class ProviderDrainError(ProviderError):
    """The old generation's completion could not be established safely."""


async def settle(task):
    """Await an owned task despite repeated cancellation of its owner."""
    while not task.done():
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            continue
        except Exception:
            break
    return task.result()


async def owned_thread(function, *args, **kwargs):
    """A thread cannot be cancelled; do not abandon its acceptance transaction."""
    task = asyncio.create_task(asyncio.to_thread(function, *args, **kwargs))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        try:
            await settle(task)
        except Exception:
            # Retrieve the exception; the cancelled caller must not continue.
            pass
        raise


async def drained_provider_text(provider, session, message):
    queue = asyncio.Queue(maxsize=8)
    end = object()
    discard = False
    failure = None
    consumed_end = False
    observed_text = False

    def failure_without_completion():
        # A matching terminal native ACK proves the work no longer owns the
        # device even when the answer was stopped or failed. Preserve that
        # provider failure; do not falsely accept it or quarantine an idle host.
        if isinstance(failure, ProviderTerminatedError):
            return failure
        # Connection establishment failed, so this attempt could not generate.
        if isinstance(failure, (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout)):
            return failure
        if isinstance(failure, httpx.HTTPStatusError) and failure.response.status_code in {400, 401, 403, 404, 405, 413, 422, 429, 503}:
            return failure
        # Complete-only adapters can explicitly report a known pre-generation
        # outage. Real network providers use HTTPX errors/terminal validation.
        if isinstance(failure, ProviderError) and not observed_text and not isinstance(failure, ProviderDrainError):
            return failure
        return ProviderDrainError("Model completion is unverified")

    async def pump():
        nonlocal failure, observed_text
        started = time.monotonic()
        generation_id = uuid4().hex
        logger.info("chat.generation_start", extra={"generation_id": generation_id, **timing_correlation()})
        try:
            if hasattr(provider, "stream"):
                async for chunk in provider.stream(session, message):
                    observed_text = observed_text or bool(chunk)
                    if not discard:
                        await queue.put(chunk)
            else:
                chunk = await provider.complete(session, message)
                if not discard:
                    await queue.put(chunk)
        except Exception as exc:
            failure = exc
        finally:
            logger.info("chat.generation_end", extra={"generation_id": generation_id, **timing_correlation(),
                "terminal": failure is None, "discarded": discard,
                "duration_ms": round((time.monotonic() - started) * 1000, 2)})
            if not discard:
                await queue.put(end)

    task = asyncio.create_task(pump(), name="owned-provider-generation")
    try:
        while True:
            item = await queue.get()
            if item is end:
                consumed_end = True
                await settle(task)
                if failure is not None:
                    raise failure_without_completion() from None
                return
            yield item
    finally:
        if not consumed_end:
            with timing_stage("provider_drain"):
                discard = True
                # Release a producer already waiting on backpressure. Future
                # chunks are discarded without building an abandoned output queue.
                while not queue.empty():
                    queue.get_nowait()
                confirmed = False
                cancel = getattr(provider, "cancel_generation", None)
                if cancel is not None:
                    # Optional private serving protocol. Its acknowledgement must
                    # follow engine UID removal + GPU synchronization. Unsupported
                    # or unavailable control falls back to natural-terminal drain.
                    try:
                        confirmed = await settle(asyncio.create_task(cancel()))
                    except Exception:
                        pass
                await settle(task)
                if failure is not None and not confirmed:
                    raise failure_without_completion() from None
