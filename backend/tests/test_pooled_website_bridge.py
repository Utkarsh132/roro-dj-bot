import asyncio
import base64
from dataclasses import replace
from datetime import timedelta
import json

import httpx
import pytest
from sqlalchemy import func, select

from app.config import Settings
from app.db.models import AuthSessionModel, ChatMessageModel, utc_now
from app.services.exceptions import AuthenticationError, AuthenticationVerificationUnavailableError
from app.services.service_http import ServiceHttpClients
from app.services.website_bridge import WebsiteBridge

KEY = 'synthetic-website-key-' + 'x' * 32


def owner(handle):
    return ServiceHttpClients(
        async_client_factory=lambda **kw: httpx.AsyncClient(transport=httpx.MockTransport(
            lambda _: httpx.Response(500)), **kw),
        sync_client_factory=lambda **kw: httpx.Client(transport=httpx.MockTransport(handle), **kw))


def claims_for(request):
    encoded = request.headers['x-roro-bridge-assertion']
    return json.loads(base64.urlsafe_b64decode(encoded + '=' * (-len(encoded) % 4)))


def live(claims):
    return {'active': True, 'sub': claims['sub'], 'sid': claims['sid'], 'handle': 'synthetic',
            'expires_at': (utc_now() + timedelta(hours=1)).isoformat()}


@pytest.mark.asyncio
async def test_pooled_verifications_are_fresh_and_never_share_user_proofs_or_cookies():
    requests = []
    def handle(request):
        requests.append((request, claims_for(request)))
        assert 'cookie' not in request.headers and 'authorization' not in request.headers
        return httpx.Response(200, json=live(requests[-1][1]), headers={'set-cookie': 'identity=other; Path=/'})
    async with owner(handle) as clients:
        bridge = WebsiteBridge(None, Settings(website_bridge_secret=KEY), client_scope=clients.website)
        for subject, sid in [('synthetic-a', 'session-a'), ('synthetic-b', 'session-b'), ('synthetic-a', 'session-a')]:
            result = await asyncio.to_thread(bridge.validate_session, subject, sid)
            assert (result['sub'], result['sid']) == (subject, sid)
        assert len({claims['nonce'] for _, claims in requests}) == 3
        assert len(requests) == 3
        assert not clients._website.cookies
        assert not clients._website.is_closed


@pytest.mark.asyncio
@pytest.mark.parametrize('mode,error', [('revoked', AuthenticationError), ('expired', AuthenticationError),
    ('unavailable', AuthenticationVerificationUnavailableError), ('malformed', AuthenticationVerificationUnavailableError),
    ('foreign', AuthenticationVerificationUnavailableError), ('pool_timeout', AuthenticationVerificationUnavailableError),
    ('redirect', AuthenticationVerificationUnavailableError)])
async def test_pooled_authority_failures_keep_their_existing_categories(mode, error):
    def handle(request):
        if mode == 'pool_timeout':
            raise httpx.PoolTimeout('synthetic pool timeout', request=request)
        if mode == 'redirect':
            return httpx.Response(302, headers={'location': 'https://external.invalid/'})
        data = live(claims_for(request))
        if mode == 'revoked': data = {'active': False}
        if mode == 'expired': data['expires_at'] = (utc_now() - timedelta(seconds=1)).isoformat()
        if mode == 'malformed': data = []
        if mode == 'foreign': data['sub'] = 'other-user'
        return httpx.Response(503 if mode == 'unavailable' else 200, json=data)
    async with owner(handle) as clients:
        bridge = WebsiteBridge(None, Settings(website_bridge_secret=KEY), client_scope=clients.website)
        with pytest.raises(error):
            await asyncio.to_thread(bridge.validate_session, 'synthetic-a', 'session-a')
        assert not clients._website.is_closed


@pytest.mark.asyncio
async def test_pooled_final_repository_check_still_denies_revoked_session(isolated_api_storage):
    active, checks = True, []
    def handle(request):
        checks.append(claims_for(request))
        return httpx.Response(200, json=live(checks[-1]) if active else {'active': False})
    async with owner(handle) as clients:
        bridge = WebsiteBridge(None, Settings(website_bridge_secret=KEY), client_scope=clients.website)
        repository = isolated_api_storage
        context = replace(repository.auth, client='website', website_subject='synthetic-a',
                          website_session_id='session-a', website_validate=bridge.validate_session)
        with repository.session_factory() as db, db.begin():
            credential = db.get(AuthSessionModel, context.token_hash)
            credential.client = 'website'
            credential.website_subject = context.website_subject
            credential.website_session_id = context.website_session_id
        repository = repository.scoped(context)
        from app.schemas import CreativeRole
        runtime, version = await asyncio.to_thread(repository.load_runtime, 'pooled-final-fence', CreativeRole.GENERAL)
        active = False
        with pytest.raises(AuthenticationError):
            await asyncio.to_thread(repository.save_turn, 'pooled-final-fence', runtime, 'synthetic request', 'synthetic reply', version)
        assert len(checks) == 2 and checks[0]['nonce'] != checks[1]['nonce']
        with repository.session_factory() as db:
            assert db.scalar(select(func.count()).select_from(ChatMessageModel)) == 0


@pytest.mark.asyncio
async def test_closed_owner_is_verification_unavailable_not_logged_out():
    calls = []
    async with owner(lambda request: calls.append(request) or httpx.Response(500)) as clients:
        bridge = WebsiteBridge(None, Settings(website_bridge_secret=KEY), client_scope=clients.website)
    with pytest.raises(AuthenticationVerificationUnavailableError):
        await asyncio.to_thread(bridge.validate_session, 'synthetic-a', 'session-a')
    assert calls == []
