import asyncio
from types import SimpleNamespace

import httpx
import pytest

from app.services.service_http import ServiceHttpClients


class AsyncClient:
    def __init__(self, **kwargs):
        self.kwargs, self.entered, self.closed = kwargs, 0, 0

    async def __aenter__(self):
        self.entered += 1
        return self

    async def __aexit__(self, *exc):
        self.closed += 1


class SyncClient:
    def __init__(self, **kwargs):
        self.kwargs, self.entered, self.closed = kwargs, 0, 0

    def __enter__(self):
        self.entered += 1
        return self

    def __exit__(self, *exc):
        self.closed += 1


def factories():
    asynchronous, synchronous = [], []
    def a(**kwargs):
        client = AsyncClient(**kwargs)
        asynchronous.append(client)
        return client
    def s(**kwargs):
        client = SyncClient(**kwargs)
        synchronous.append(client)
        return client
    return a, s, asynchronous, synchronous


@pytest.mark.asyncio
async def test_owner_constructs_bounded_separate_clients_and_borrowers_do_not_close():
    a, s, asynchronous, synchronous = factories()
    owner = ServiceHttpClients(async_client_factory=a, sync_client_factory=s)
    assert asynchronous == synchronous == []
    async with owner:
        seen = []
        for _ in range(2):
            for purpose in ('capabilities', 'generation', 'terminal'):
                async with owner.mlx(purpose) as client:
                    seen.append(client)
        assert seen[:3] == seen[3:]
        assert len({id(client) for client in seen}) == 3
        with owner.website() as first, owner.website() as second:
            assert first is second is synchronous[0]
        assert all(client.closed == 0 for client in asynchronous + synchronous)
        assert [c.kwargs['timeout'] for c in asynchronous] == [5, 180, 1]
        assert synchronous[0].kwargs['timeout'] == 2
        assert [c.kwargs['limits'].max_connections for c in asynchronous] == [2, 1, 2]
        assert synchronous[0].kwargs['limits'].max_connections == 8
        assert all(c.kwargs['trust_env'] is False and c.kwargs['follow_redirects'] is False
                   for c in asynchronous + synchronous)
    assert all(client.entered == client.closed == 1 for client in asynchronous + synchronous)
    with pytest.raises(RuntimeError, match='cannot be reopened'):
        await owner.__aenter__()


@pytest.mark.asyncio
async def test_partial_initialization_closes_entered_clients():
    created = []
    def factory(**kwargs):
        if created:
            raise ValueError('synthetic construction failure')
        client = AsyncClient(**kwargs)
        created.append(client)
        return client
    owner = ServiceHttpClients(async_client_factory=factory, sync_client_factory=SyncClient)
    with pytest.raises(ValueError):
        await owner.__aenter__()
    assert created[0].closed == 1
    with pytest.raises(httpx.PoolTimeout):
        async with owner.mlx('terminal'):
            pytest.fail('Failed owner borrowed')


@pytest.mark.asyncio
async def test_shutdown_waits_for_async_and_sync_leases_and_denies_new_borrowers():
    a, s, asynchronous, synchronous = factories()
    owner = await ServiceHttpClients(async_client_factory=a, sync_client_factory=s).__aenter__()
    generation, website = owner.mlx('generation'), owner.website()
    await generation.__aenter__()
    website.__enter__()
    closing = asyncio.create_task(owner.__aexit__(None, None, None))
    await asyncio.sleep(.01)
    assert not closing.done()
    with pytest.raises(httpx.PoolTimeout, match='unavailable'):
        with owner.website():
            pytest.fail('Closing owner borrowed')
    with pytest.raises(httpx.PoolTimeout, match='unavailable'):
        async with owner.mlx('terminal'):
            pytest.fail('Closing owner borrowed')
    await generation.__aexit__(None, None, None)
    assert not closing.done()
    assert all(client.closed == 0 for client in asynchronous + synchronous)
    website.__exit__(None, None, None)
    await asyncio.wait_for(closing, 1)
    assert all(client.closed == 1 for client in asynchronous + synchronous)


@pytest.mark.asyncio
async def test_async_scope_cannot_cross_event_loops():
    async with ServiceHttpClients(async_client_factory=AsyncClient, sync_client_factory=SyncClient) as owner:
        async def borrow():
            async with owner.mlx('generation'):
                pytest.fail('Wrong loop borrowed')
        with pytest.raises(RuntimeError, match='another event loop'):
            await asyncio.to_thread(lambda: asyncio.run(borrow()))
        with pytest.raises(ValueError, match='Unknown'):
            async with owner.mlx('unknown'):
                pytest.fail('Unknown scope borrowed')


@pytest.mark.asyncio
async def test_cancelled_shutdown_still_waits_for_borrowers_and_closes_once():
    a, s, asynchronous, synchronous = factories()
    owner = await ServiceHttpClients(async_client_factory=a, sync_client_factory=s).__aenter__()
    lease = owner.website()
    lease.__enter__()
    closing = asyncio.create_task(owner.__aexit__(None, None, None))
    await asyncio.sleep(.01)
    closing.cancel()
    await asyncio.sleep(.01)
    assert not closing.done()
    assert all(client.closed == 0 for client in asynchronous + synchronous)
    lease.__exit__(None, None, None)
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(closing, 1)
    assert all(client.closed == 1 for client in asynchronous + synchronous)
    await owner.__aexit__(None, None, None)
    assert all(client.closed == 1 for client in asynchronous + synchronous)


@pytest.mark.asyncio
async def test_cookie_rejection_across_reused_async_and_sync_transports():
    requests = []
    def handle(request):
        requests.append(request)
        return httpx.Response(200, headers={'set-cookie': 'private=synthetic; Path=/'}, json={'ok': True})
    transport = httpx.MockTransport(handle)
    async with ServiceHttpClients(
        async_client_factory=lambda **kw: httpx.AsyncClient(transport=transport, **kw),
        sync_client_factory=lambda **kw: httpx.Client(transport=transport, **kw),
    ) as owner:
        for _ in range(2):
            async with owner.mlx('capabilities') as client:
                await client.get('http://127.0.0.1/synthetic')
                assert not client.cookies
            with owner.website() as client:
                client.post('http://127.0.0.1/synthetic')
                assert not client.cookies
        assert all('cookie' not in request.headers and 'authorization' not in request.headers
                   for request in requests)


@pytest.mark.asyncio
async def test_lifespan_owner_is_injected_and_removed_between_runs(monkeypatch):
    import app.main as main
    created = []
    def owner_factory():
        owner = ServiceHttpClients(async_client_factory=AsyncClient, sync_client_factory=SyncClient)
        created.append(owner)
        return owner
    monkeypatch.setattr(main, 'init_db', lambda: None)
    monkeypatch.setattr(main.settings, 'model_provider', 'fallback')
    app = SimpleNamespace(state=SimpleNamespace(service_http_factory=owner_factory))
    for _ in range(2):
        async with main.lifespan(app):
            assert app.state.service_http is created[-1]
        assert not hasattr(app.state, 'service_http')
        assert created[-1]._closing
    assert created[0] is not created[1]
