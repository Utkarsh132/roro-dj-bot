"""Lifespan-owned, cookie-free HTTP clients for private service transports.

Only connections are shared. Identity proofs, model ownership and cancellation
state remain per request. Importing this module constructs no clients.
"""
from __future__ import annotations

import asyncio
from contextlib import AsyncExitStack, asynccontextmanager, contextmanager
from http.cookiejar import CookieJar, DefaultCookiePolicy
import threading

import httpx


class _RejectCookies(DefaultCookiePolicy):
    def set_ok(self, cookie, request):
        return False

    def return_ok(self, cookie, request):
        return False


def cookie_free_jar():
    return CookieJar(policy=_RejectCookies())


class ServiceHttpClients:
    """One owner per event loop; borrowed scopes never close shared clients.

    The sync client can be borrowed by repository worker threads. Shutdown gates
    new borrowers and waits for existing scopes before closing their transports.
    Generation and terminal/control pools are independent so Stop is never
    blocked behind an occupied generation connection.
    """

    _ASYNC = {
        "capabilities": (5, 2, 1),
        "generation": (180, 1, 1),
        "terminal": (1, 2, 1),
    }

    def __init__(self, *, async_client_factory=None, sync_client_factory=None):
        self._async_factory = async_client_factory
        self._sync_factory = sync_client_factory
        self._clients = {}
        self._website = None
        self._loop = None
        self._stack = None
        self._started = False
        self._closing = False
        self._leases = 0
        self._condition = threading.Condition()
        self._close_task = None

    async def __aenter__(self):
        if self._started:
            raise RuntimeError("Service HTTP owner cannot be reopened")
        self._started = True
        self._loop = asyncio.get_running_loop()
        stack = self._stack = AsyncExitStack()
        await stack.__aenter__()
        try:
            # Resolve defaults here: existing tests and direct callers can still
            # replace HTTPX factories before construction.
            async_factory = self._async_factory or httpx.AsyncClient
            sync_factory = self._sync_factory or httpx.Client
            for purpose, (timeout, maximum, keepalive) in self._ASYNC.items():
                client = async_factory(timeout=timeout, trust_env=False, follow_redirects=False,
                    cookies=cookie_free_jar(), limits=httpx.Limits(
                        max_connections=maximum, max_keepalive_connections=keepalive))
                self._clients[purpose] = await stack.enter_async_context(client)
            context = sync_factory(timeout=2, trust_env=False, follow_redirects=False,
                cookies=cookie_free_jar(), limits=httpx.Limits(
                    max_connections=8, max_keepalive_connections=4))
            self._website = context.__enter__()
            stack.push_async_callback(asyncio.to_thread, context.__exit__, None, None, None)
        except BaseException:
            self._closing = True
            await stack.aclose()
            raise
        return self

    def _borrow(self):
        with self._condition:
            if self._closing or self._website is None:
                raise httpx.PoolTimeout("Service HTTP transport is unavailable")
            self._leases += 1

    def _release(self):
        with self._condition:
            self._leases -= 1
            self._condition.notify_all()

    @asynccontextmanager
    async def mlx(self, purpose):
        if asyncio.get_running_loop() is not self._loop:
            raise RuntimeError("Service HTTP transport belongs to another event loop")
        if purpose not in self._ASYNC:
            raise ValueError("Unknown private model transport purpose")
        self._borrow()
        try:
            yield self._clients[purpose]
        finally:
            self._release()

    @contextmanager
    def website(self):
        self._borrow()
        try:
            yield self._website
        finally:
            self._release()

    def _wait_for_borrowers(self):
        with self._condition:
            while self._leases:
                self._condition.wait()

    async def _close(self):
        # A final verification may run inside an owned repository thread. Do
        # not close its client underneath it or block the event loop waiting.
        await asyncio.to_thread(self._wait_for_borrowers)
        try:
            if self._stack is not None:
                await self._stack.aclose()
        finally:
            self._website = None
            self._clients.clear()

    async def __aexit__(self, *exc):
        with self._condition:
            self._closing = True
        if self._close_task is None:
            self._close_task = asyncio.create_task(self._close())
        try:
            await asyncio.shield(self._close_task)
        except asyncio.CancelledError:
            # Do not abandon the sync borrower waiter or close underneath an
            # owned final verification when shutdown itself is cancelled.
            while not self._close_task.done():
                try:
                    await asyncio.shield(self._close_task)
                except asyncio.CancelledError:
                    continue
            self._close_task.result()
            raise
