"""The website session is the authority; stored DJ credentials never establish SSO."""
import hashlib
import json
import secrets
import time
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.config import Settings
from app.db.models import AuthSessionModel, UserModel, WebsiteIdentityModel, ChatMessageModel, utc_now
from app.main import app, get_current_auth, settings
from app.schemas import CreativeRole
from app.services.auth import AuthService
from app.services.exceptions import AuthenticationError, AuthenticationVerificationUnavailableError
from app.services.website_bridge import WebsiteBridge, encode_assertion

KEY = 'test-website-key-with-at-least-32-characters'
SUB = 'website-immutable-user-a-123456'
SID = 'website-immutable-session-123456'


def headers(path, method='GET', body=b'', **changes):
    now = int(time.time())
    claims = dict(v=1, iss='roro-website', aud='dj-api', sub=SUB, sid=SID,
        iat=now, exp=now+30, nonce=secrets.token_urlsafe(24), method=method, path=path,
        body_sha256=hashlib.sha256(body).hexdigest())
    claims.update(changes)
    encoded, signature = encode_assertion(claims, KEY)
    return {'x-roro-bridge-assertion': encoded, 'x-roro-bridge-signature': signature}


def fake_request(path='/api/v1/auth/me', method='GET', body=b'', peer='127.0.0.1', **changes):
    return SimpleNamespace(headers=headers(path, method, body, **changes), method=method,
        client=SimpleNamespace(host=peer), scope={'path':path, 'query_string':b''},
        state=SimpleNamespace(body_sha256=hashlib.sha256(body).hexdigest()))


@pytest.fixture
def bridge(isolated_api_storage, monkeypatch):
    config=Settings(auth_cookie_secure=False, website_bridge_secret=KEY)
    service=WebsiteBridge(isolated_api_storage.session_factory, config)
    live=dict(active=True, sub=SUB, sid=SID, handle='same-display-name',
        expires_at=(utc_now()+timedelta(hours=1)).isoformat())
    monkeypatch.setattr(service, 'validate_session', Mock(return_value=live))
    return service


@pytest.mark.parametrize('changes', [dict(v=2),dict(iss='fake'),dict(aud='fake'),dict(sub='unsafe/path'),
 dict(iat=lambda: int(time.time())+60),dict(exp=lambda: int(time.time())-1),dict(exp=lambda: int(time.time())+100),
 dict(method='POST'),dict(path='/api/v1/sessions'),dict(body_sha256='0'*64)])
def test_rejects_unbound_or_invalid_claims_before_identity_creation(bridge, changes):
    request=fake_request()
    encoded,signature=encode_assertion(dict(v=1,iss="roro-website",aud="dj-api",sub=SUB,sid=SID,iat=int(time.time()),exp=int(time.time())+30,nonce=secrets.token_urlsafe(24),method="GET",path="/api/v1/auth/me",body_sha256=hashlib.sha256(b"").hexdigest(),**{}),KEY)
    import base64
    claims=json.loads(base64.urlsafe_b64decode(encoded+"="*(-len(encoded)%4)));claims.update({key: value() if callable(value) else value for key, value in changes.items()})
    encoded,signature=encode_assertion(claims,KEY)
    request.headers={"x-roro-bridge-assertion":encoded,"x-roro-bridge-signature":signature}
    with pytest.raises(AuthenticationError):bridge.authenticate(request)
    bridge.validate_session.assert_not_called()


def test_signature_replay_peer_and_mapping(bridge):
    request=fake_request(); request.headers['x-roro-bridge-signature']='0'*64
    with pytest.raises(AuthenticationError):bridge.authenticate(request)
    with pytest.raises(AuthenticationError):bridge.authenticate(fake_request(peer='192.168.1.2'))
    request=fake_request();a=bridge.authenticate(request)
    with pytest.raises(AuthenticationError):bridge.authenticate(request)
    b=bridge.authenticate(fake_request())
    assert a.user_id==b.user_id and a.client=='website'
    with bridge.factory() as db:
        user=db.get(UserModel,a.user_id)
        assert user.password_hash=='!website-only'
        assert db.scalar(select(func.count()).select_from(WebsiteIdentityModel))==1
    # Names never claim an existing account or its saved conversations.
    assert a.user_id!='fixture-user'


def test_only_a_genuine_bound_expired_assertion_is_verification_unavailable(bridge):
    now = int(time.time())
    expired = dict(iat=now - 31, exp=now - 1)
    with pytest.raises(AuthenticationVerificationUnavailableError):
        bridge.authenticate(fake_request(**expired))
    # An expired transport proof does not relax signature, binding or shape
    # checks, nor can it create a principal before fresh authority verification.
    forged = fake_request(**expired)
    forged.headers['x-roro-bridge-signature'] = '0' * 64
    with pytest.raises(AuthenticationError):
        bridge.authenticate(forged)
    for malformed in [dict(method='POST'), dict(path='/api/v1/sessions'),
                      dict(sub='unsafe/path'), dict(iat=now - 100)]:
        import base64
        request = fake_request(**expired)
        encoded = request.headers['x-roro-bridge-assertion']
        claims = json.loads(base64.urlsafe_b64decode(encoded + '=' * (-len(encoded) % 4)))
        claims.update(malformed)
        encoded, signature = encode_assertion(claims, KEY)
        request.headers = {'x-roro-bridge-assertion': encoded, 'x-roro-bridge-signature': signature}
        with pytest.raises(AuthenticationError):
            bridge.authenticate(request)
    bridge.validate_session.assert_not_called()
    with bridge.factory() as db:
        assert db.scalar(select(func.count()).select_from(WebsiteIdentityModel)) == 0
        assert db.scalar(select(func.count()).select_from(ChatMessageModel)) == 0


def test_used_assertion_stays_a_replay_just_after_transport_expiry(bridge, monkeypatch):
    import app.services.website_bridge as module
    now = int(time.time())
    request = fake_request(iat=now, exp=now + 1)
    bridge.authenticate(request)
    monkeypatch.setattr(module.time, 'time', lambda: now + 2)
    with pytest.raises(AuthenticationError):
        bridge.authenticate(request)
    assert bridge.validate_session.call_count == 1


def test_full_replay_guard_is_unavailable_but_known_replay_is_invalid(bridge, monkeypatch):
    import app.services.website_bridge as module
    now = int(time.time())
    used_nonce = 'used_nonce_value_123456'
    nonces = {f'synthetic-nonce-{index:05d}': now + 30 for index in range(4095)}
    nonces[used_nonce] = now + 30
    monkeypatch.setattr(module, '_nonces', nonces)
    with pytest.raises(AuthenticationVerificationUnavailableError):
        bridge.authenticate(fake_request())
    with pytest.raises(AuthenticationError):
        bridge.authenticate(fake_request(nonce=used_nonce))
    assert len(module._nonces) == 4096
    bridge.validate_session.assert_not_called()


def test_same_name_different_subject_creates_private_principal(bridge):
    a=bridge.authenticate(fake_request())
    bridge.validate_session.return_value.update(sub=SUB+'b')
    b=bridge.authenticate(fake_request(sub=SUB+'b'))
    assert a.user_id!=b.user_id


def test_final_repository_guard_rechecks_live_website_session(bridge, isolated_api_storage):
    context=bridge.authenticate(fake_request())
    repo=isolated_api_storage.scoped(context)
    runtime,version=repo.load_runtime('owned-website-test',CreativeRole.GENERAL)
    bridge.validate_session.side_effect=AuthenticationError('expired')
    with pytest.raises(AuthenticationError):
        repo.save_turn('owned-website-test',runtime,'user','assistant',version)
    with bridge.factory() as db:
        assert db.scalar(select(func.count()).select_from(ChatMessageModel))==0


@pytest.mark.parametrize('stream', [False,True])
def test_both_endpoints_preserve_ownership_and_restore(bridge,isolated_api_storage,monkeypatch,stream):
    app.dependency_overrides.pop(get_current_auth,None)
    monkeypatch.setattr(settings,'website_bridge_secret',bridge.settings.website_bridge_secret)
    monkeypatch.setattr(settings,'auth_cookie_secure',False)
    monkeypatch.setattr(WebsiteBridge,'validate_session',lambda self,sub,sid: dict(active=True,sub=sub,sid=sid,
        handle='same-display-name',expires_at=(utc_now()+timedelta(hours=1)).isoformat()))
    client=TestClient(app,base_url='http://127.0.0.1:8000',client=('127.0.0.1',45000))
    path='/api/v1/chat'+('/stream' if stream else '')
    body=json.dumps({'session_id':'website-owner', 'message':'Spell Eb minor triad.', 'role':'musician'}).encode()
    response=client.post(path,content=body,headers={**headers(path,'POST',body),'content-type':'application/json'})
    assert response.status_code==200
    other=headers('/api/v1/sessions/website-owner',sub=SUB+'b')
    assert client.get('/api/v1/sessions/website-owner',headers=other).status_code==404
    restored=client.get('/api/v1/sessions/website-owner',headers=headers('/api/v1/sessions/website-owner'))
    assert len(restored.json()['messages'])==2
    assert restored.headers['cache-control']=='no-store'


def test_introspection_outage_fails_closed_without_secrets(bridge,monkeypatch):
    import httpx
    # Test the real verifier instead of fixture override.
    monkeypatch.setattr(httpx.Client,'post',Mock(side_effect=httpx.ConnectError('private detail')))
    with pytest.raises(AuthenticationVerificationUnavailableError,match='could not be verified'):
        WebsiteBridge(bridge.factory,bridge.settings).validate_session(SUB,SID)


@pytest.mark.parametrize('status,data,error_type', [
    (200, {'active': False}, AuthenticationError),
    (200, {'active': True, 'sub': 'different'}, AuthenticationVerificationUnavailableError),
    (200, [], AuthenticationVerificationUnavailableError),
    (503, {'active': False}, AuthenticationVerificationUnavailableError),
    (401, {'active': False}, AuthenticationVerificationUnavailableError),
])
def test_only_successful_authority_denial_means_session_ended(bridge, monkeypatch, status, data, error_type):
    import httpx
    response = httpx.Response(status, json=data, request=httpx.Request('POST', bridge.settings.website_session_url))
    monkeypatch.setattr(httpx.Client, 'post', Mock(return_value=response))
    with pytest.raises(error_type):
        WebsiteBridge(bridge.factory, bridge.settings).validate_session(SUB, SID)


@pytest.mark.parametrize('path', ['/api/v1/auth/me', '/api/v1/chat', '/api/v1/chat/stream'])
def test_unavailable_authentication_is_503_before_private_operation(bridge, monkeypatch, path):
    app.dependency_overrides.pop(get_current_auth, None)
    monkeypatch.setattr(settings, 'website_bridge_secret', bridge.settings.website_bridge_secret)
    monkeypatch.setattr(settings, 'auth_cookie_secure', False)
    monkeypatch.setattr(WebsiteBridge, 'validate_session', Mock(side_effect=AuthenticationVerificationUnavailableError('private details')))
    client = TestClient(app, base_url='http://127.0.0.1:8000', client=('127.0.0.1', 45000))
    body = json.dumps({'session_id': 'unavailable-auth', 'message': 'Spell Eb minor triad.'}).encode()
    response = (client.get(path, headers=headers(path)) if path.endswith('/me') else
                client.post(path, content=body, headers={**headers(path, 'POST', body), 'content-type': 'application/json'}))
    assert response.status_code == 503 and response.json()['code'] == 'auth_unavailable'
    assert response.headers['retry-after'] == '2' and 'private details' not in response.text
    with bridge.factory() as db:
        assert db.scalar(select(func.count()).select_from(ChatMessageModel)) == 0


@pytest.mark.parametrize('path', ['/api/v1/auth/me', '/api/v1/chat', '/api/v1/chat/stream'])
@pytest.mark.parametrize('forged', [False, True])
def test_expired_transport_assertion_is_closed_without_false_logout_or_persistence(bridge, monkeypatch, path, forged):
    app.dependency_overrides.pop(get_current_auth, None)
    monkeypatch.setattr(settings, 'website_bridge_secret', bridge.settings.website_bridge_secret)
    monkeypatch.setattr(settings, 'auth_cookie_secure', False)
    verifier = Mock(side_effect=AssertionError('An expired proof must not reach private work'))
    monkeypatch.setattr(WebsiteBridge, 'validate_session', verifier)
    client = TestClient(app, base_url='http://127.0.0.1:8000', client=('127.0.0.1', 45000))
    body = json.dumps({'session_id': 'expired-transport', 'message': 'Spell Eb minor triad.'}).encode()
    now = int(time.time())
    outgoing = headers(path, 'GET' if path.endswith('/me') else 'POST',
                       b'' if path.endswith('/me') else body, iat=now - 31, exp=now - 1)
    if forged:
        outgoing['x-roro-bridge-signature'] = '0' * 64
    response = (client.get(path, headers=outgoing) if path.endswith('/me') else
                client.post(path, content=body, headers={**outgoing, 'content-type': 'application/json'}))
    assert response.status_code == (401 if forged else 503)
    if not forged:
        assert response.json()['code'] == 'auth_unavailable'
        assert response.headers['retry-after'] == '2'
    verifier.assert_not_called()
    with bridge.factory() as db:
        assert db.scalar(select(func.count()).select_from(WebsiteIdentityModel)) == 0
        assert db.scalar(select(func.count()).select_from(AuthSessionModel).where(AuthSessionModel.client == 'website')) == 0
        assert db.scalar(select(func.count()).select_from(ChatMessageModel)) == 0


def test_final_repository_guard_unavailable_rolls_back_turn_without_revoking_identity(bridge, isolated_api_storage):
    context = bridge.authenticate(fake_request())
    repo = isolated_api_storage.scoped(context)
    runtime, version = repo.load_runtime('unavailable-save', CreativeRole.GENERAL)
    # The established context remains resumable once the authority is reachable;
    # a failed verification grants no write and creates no synthetic logout.
    bridge.validate_session.side_effect = AuthenticationVerificationUnavailableError('temporary')
    with pytest.raises(AuthenticationVerificationUnavailableError):
        repo.save_turn('unavailable-save', runtime, 'user', 'assistant', version)
    with bridge.factory() as db:
        assert db.scalar(select(func.count()).select_from(ChatMessageModel)) == 0
    bridge.validate_session.side_effect = None
    assert bridge.authenticate(fake_request()).user_id == context.user_id


def test_opt_in_private_service_peer_still_requires_bound_signed_website_identity(bridge):
    bridge.settings.website_bridge_networks = '10.42.0.7/32'
    assert bridge.authenticate(fake_request(peer='10.42.0.7')).website_subject == SUB
    for peer in ['10.42.0.8', '192.168.1.2', '203.0.113.1']:
        with pytest.raises(AuthenticationError): bridge.authenticate(fake_request(peer=peer))
    request = fake_request(peer='10.42.0.7')
    request.headers['x-roro-bridge-signature'] = '0' * 64
    with pytest.raises(AuthenticationError): bridge.authenticate(request)


@pytest.mark.parametrize('value', ['0.0.0.0/0', '10.0.0.0/8', '203.0.113.0/24', '::/0', 'fc00::/7', '10.42.0.1/24'])
def test_rejects_broad_public_or_noncanonical_bridge_networks(value):
    with pytest.raises(ValueError): Settings(website_bridge_secret=KEY, website_bridge_networks=value)


def test_remote_bridge_configuration_retains_https_fixed_endpoint_and_strong_key():
    config=Settings(website_bridge_secret=KEY, website_bridge_networks='10.42.0.7/32', website_session_url='https://website.staging.example.invalid/api/internal/dj/session')
    assert config.website_bridge_networks == '10.42.0.7/32'
    for endpoint in ['http://website.staging.example.invalid/api/internal/dj/session', 'https://user:pass@example.invalid/api/internal/dj/session', 'https://example.invalid/other', 'https://example.invalid/api/internal/dj/session?target=evil']:
        with pytest.raises(ValueError): Settings(website_bridge_secret=KEY, website_session_url=endpoint)
    with pytest.raises(ValueError): Settings(website_bridge_secret=None, website_session_url=config.website_session_url)
