"""Signed-in beta activation and immutable website authority, isolated only."""
from contextlib import contextmanager
from datetime import timedelta
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.db.models import utc_now
from app.main import app, settings as app_settings
from app.repositories.session_repository import SessionRepository
from app.schemas import CreativeRole
from app.services.admission import ProviderReadiness
from app.services.auth import AuthService
from app.services.exceptions import CopilotAccessError, SessionNotFoundError
from app.services.website_bridge import WebsiteBridge
from test_website_bridge import KEY, fake_request


def public_settings(**changes):
    values = dict(copilot_public_signed_in=True, durable_admission_enabled=True,
        website_bridge_secret=KEY, model_provider='mlx', mlx_url='http://127.0.0.1:9',
        mlx_control_key='synthetic-signed-in-control-key-at-least-32-characters',
        voice_enabled=False, warm_model_on_start=False)
    return Settings(_env_file=None, **(values | changes))


@pytest.mark.parametrize('changes,reason', [
    ({'website_bridge_secret': None}, 'website bridge signing key'),
    ({'model_provider': 'fallback'}, 'configured MLX provider'),
    ({'model_provider': 'ollama'}, 'configured MLX provider'),
    ({'mlx_control_key': None}, 'authenticated model control'),
    ({'voice_enabled': True}, 'Voice transcription must remain disabled'),
    ({'auth_cookie_secure': False}, 'secure authentication cookies'),
    ({'durable_admission_enabled': False}, 'durable admission'),
    ({'beta_website_auth_required': True}, 'exit from allowlist mode'),
    ({'mlx_url': 'http://private-inference.invalid:8080'}, 'exact loopback HTTP origin'),
])
def test_incomplete_or_incompatible_enabled_beta_refuses_startup(changes, reason):
    with pytest.raises(ValueError, match=reason):
        public_settings(**changes)


def test_disabled_preparation_profile_needs_no_secrets_but_cannot_authorize():
    config = public_settings(copilot_enabled=False, website_bridge_secret=None,
                             model_provider='fallback', mlx_control_key=None)
    with pytest.raises(CopilotAccessError) as denied:
        AuthService(None, config).authorize_copilot('website')
    assert denied.value.code == 'copilot_disabled'
    # Existing non-beta development providers are not promoted or prohibited.
    assert Settings(_env_file=None).model_provider == 'fallback'


def test_public_beta_retains_conservative_limits_and_can_be_stricter():
    config = public_settings()
    assert (config.copilot_daily_requests, config.copilot_daily_output_tokens,
            config.copilot_global_daily_requests, config.copilot_global_daily_output_tokens) == (10, 10000, 100, 50000)
    assert (config.global_max_inflight, config.user_max_inflight,
            config.expensive_request_timeout_seconds, config.copilot_max_generation_passes,
            config.copilot_output_tokens_per_pass) == (1, 1, 120, 4, 500)
    strict = public_settings(copilot_daily_requests=2, copilot_daily_output_tokens=2000,
        copilot_global_daily_requests=4, copilot_global_daily_output_tokens=4000)
    assert strict.copilot_daily_requests == 2 and strict.copilot_global_daily_output_tokens == 4000


def test_quota_and_charged_pass_survive_fresh_engine_and_controller(isolated_api_storage):
    from sqlalchemy import select
    from sqlalchemy.orm import sessionmaker
    from app.db.models import CopilotUsageDayModel
    from app.db.session import build_engine
    from app.services.admission import AdmissionController, RequestLimitError
    from app.services.durable_admission import request_binding
    config = public_settings(copilot_daily_requests=1)
    owner = isolated_api_storage.auth.user_id
    factory = isolated_api_storage.session_factory
    controller = AdmissionController(config, session_factory=factory)
    key, fingerprint = request_binding(owner, 'quota-persist', 'turn-A', 'a' * 64)
    permit = controller.acquire(owner, dedupe_key=key, request_fingerprint=fingerprint)
    controller.store.reserve_pass(permit.lease_id, permit.ownership_token)
    permit.release()
    fresh_engine = build_engine(str(factory.kw['bind'].url))
    fresh_factory = sessionmaker(fresh_engine, expire_on_commit=False)
    try:
        restarted = AdmissionController(config, session_factory=fresh_factory)
        assert restarted.capacity()['available'] == 1
        key, fingerprint = request_binding(owner, 'quota-persist', 'turn-B', 'b' * 64)
        with pytest.raises(RequestLimitError) as denied:
            restarted.acquire(owner, dedupe_key=key, request_fingerprint=fingerprint)
        assert denied.value.code == 'daily_quota_exhausted'
        with fresh_factory() as db:
            row = db.scalar(select(CopilotUsageDayModel).where(CopilotUsageDayModel.scope == 'account:' + owner))
            assert (row.requests, row.reserved_output_tokens, row.charged_output_tokens) == (1, 0, 500)
    finally:
        fresh_engine.dispose()


def test_disabled_readiness_does_not_probe_model_or_disable_liveness(monkeypatch):
    probe = AsyncMock(side_effect=AssertionError('Disabled beta must not probe inference'))
    monkeypatch.setattr(app.state.readiness, 'check', probe)
    monkeypatch.setattr(app_settings, 'copilot_enabled', False)
    with TestClient(app) as client:
        assert client.get('/health').status_code == 200
        disabled = client.get('/ready')
        assert disabled.status_code == 503 and disabled.json()['reason'] == 'copilot_disabled'
        assert disabled.json()['api_alive'] and disabled.json()['model_ready'] is False
        probe.assert_not_called()
        monkeypatch.setattr(app_settings, 'copilot_enabled', True)
        probe.side_effect = None
        probe.return_value = ProviderReadiness(True, True, 'synthetic-ready')
        recovered = client.get('/ready')
    assert recovered.status_code == 200 and recovered.json()['model_ready']
    probe.assert_awaited_once()


def test_two_uninvited_eligible_website_ids_keep_separate_owned_history(isolated_api_storage):
    config = public_settings()
    subjects = {'signed-in-owner-A': 'signed-in-session-A', 'signed-in-owner-B': 'signed-in-session-B'}
    def authority(request):
        import base64, json
        encoded = request.headers['x-roro-bridge-assertion']
        claims = json.loads(base64.urlsafe_b64decode(encoded + '=' * (-len(encoded) % 4)))
        assert subjects[claims['sub']] == claims['sid']
        return httpx.Response(200, json=dict(active=True, sub=claims['sub'], sid=claims['sid'],
            handle='same-display-name', expires_at=(utc_now() + timedelta(hours=1)).isoformat(),
            copilot={'enabled': True, 'beta_required': False, 'approved': True}))
    with httpx.Client(transport=httpx.MockTransport(authority)) as client:
        @contextmanager
        def scope():
            yield client
        bridge = WebsiteBridge(isolated_api_storage.session_factory, config, client_scope=scope)
        contexts = [bridge.authenticate(fake_request(sub=sub, sid=sid)) for sub, sid in subjects.items()]
        assert contexts[0].user_id != contexts[1].user_id
        assert all(context.client == 'website' for context in contexts)
        repository = SessionRepository(isolated_api_storage.session_factory)
        owner, foreign = [repository.scoped(context) for context in contexts]
        runtime, version = owner.load_runtime('signed-in-private-history', CreativeRole.PRODUCER)
        source = dict(title='Synthetic source card', url='https://example.invalid/source', kind='knowledge', marker='[KB1]')
        owner.save_turn('signed-in-private-history', runtime, 'Synthetic question', 'Synthetic answer [KB1]', version,
                        sources=[source])
        for operation in [foreign.get_session_with_messages, foreign.authorize_session]:
            with pytest.raises(SessionNotFoundError):
                operation('signed-in-private-history')
        # Construct a fresh reader, as after an API restart; no identity relabel.
        restored = SessionRepository(isolated_api_storage.session_factory).scoped(contexts[0]).get_session_with_messages('signed-in-private-history')
        assert len(restored['messages']) == 2
        assert restored['messages'][1]['sources'][0]['marker'] == '[KB1]'
        assert restored['messages'][1]['content'] == 'Synthetic answer [KB1]'
