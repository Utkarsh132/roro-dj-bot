import json
from datetime import timedelta
from unittest.mock import Mock

import httpx
import pytest
from sqlalchemy import func, select

from app.config import Settings
from app.db.models import ChatMessageModel, AuthSessionModel, utc_now
from app.schemas import CreativeRole
from app.services.auth import AuthService
from app.services.exceptions import CopilotAccessError, AuthenticationVerificationUnavailableError
from app.services.website_bridge import WebsiteBridge
from test_website_bridge import KEY, SUB, SID, bridge, fake_request


@pytest.mark.parametrize('policy,code', [
    ({'enabled': False, 'beta_required': True, 'approved': True}, 'copilot_disabled'),
    ({'enabled': True, 'beta_required': True, 'approved': False}, 'beta_not_approved'),
])
def test_signed_live_session_can_be_denied_copilot_without_logout(bridge, monkeypatch, policy, code):
    config = Settings(website_bridge_secret=KEY, beta_website_auth_required=True)
    data = {'active': True, 'sub': SUB, 'sid': SID, 'handle': 'Synthetic',
            'expires_at': (utc_now() + timedelta(hours=1)).isoformat(), 'copilot': policy}
    response = httpx.Response(200, json=data, request=httpx.Request('POST', config.website_session_url))
    monkeypatch.setattr(httpx.Client, 'post', Mock(return_value=response))
    with pytest.raises(CopilotAccessError) as caught:
        WebsiteBridge(bridge.factory, config).validate_session(SUB, SID)
    assert caught.value.code == code
    with bridge.factory() as db:
        assert db.scalar(select(func.count()).select_from(AuthSessionModel)) == 1  # unchanged autouse fixture


@pytest.mark.parametrize('policy', [None, {'enabled': True, 'beta_required': False, 'approved': True},
    {'enabled': 1, 'beta_required': True, 'approved': True}, {'enabled': True, 'approved': True}])
def test_required_beta_policy_never_falls_back_on_missing_or_malformed_authority(bridge, monkeypatch, policy):
    config = Settings(website_bridge_secret=KEY, beta_website_auth_required=True)
    data = {'active': True, 'sub': SUB, 'sid': SID, 'handle': 'Synthetic',
            'expires_at': (utc_now() + timedelta(hours=1)).isoformat(), 'copilot': policy}
    monkeypatch.setattr(httpx.Client, 'post', Mock(return_value=httpx.Response(200, json=data,
        request=httpx.Request('POST', config.website_session_url))))
    with pytest.raises(AuthenticationVerificationUnavailableError):
        WebsiteBridge(bridge.factory, config).validate_session(SUB, SID)


def test_native_credentials_cannot_bypass_explicit_website_beta(isolated_api_storage):
    service = AuthService(isolated_api_storage.session_factory, Settings(beta_website_auth_required=True))
    with pytest.raises(CopilotAccessError, match='existing website account'):
        service.login('fixture-account', 'unused', 'native')


@pytest.mark.parametrize('setting,code', [
    ('copilot_enabled', 'copilot_disabled'),
    ('beta_website_auth_required', 'website_login_required'),
])
def test_previously_issued_native_context_rechecks_policy_before_save(isolated_api_storage, setting, code):
    settings = Settings()
    service = AuthService(isolated_api_storage.session_factory, settings)
    service.create_user('policy-fixture-native', 'Synthetic-fixture-password-123')
    context, token = service.login('policy-fixture-native', 'Synthetic-fixture-password-123', 'native')
    assert service.authenticate(token).user_id == context.user_id
    repo = isolated_api_storage.scoped(context)
    runtime, version = repo.load_runtime('native-policy-flip', CreativeRole.GENERAL)
    setattr(settings, setting, setting != 'copilot_enabled')
    with pytest.raises(CopilotAccessError) as caught:
        repo.save_turn('native-policy-flip', runtime, 'synthetic task', 'provisional answer', version)
    assert caught.value.code == code
    with isolated_api_storage.session_factory() as db:
        assert db.scalar(select(func.count()).select_from(ChatMessageModel)) == 0
        assert db.get(AuthSessionModel, context.token_hash).revoked_at is None
    setattr(settings, setting, setting == 'copilot_enabled')
    assert service.authenticate(token).user_id == context.user_id


@pytest.mark.parametrize('code', ['copilot_disabled', 'beta_not_approved'])
def test_access_withdrawal_rolls_back_accepted_turn_without_destroying_identity(bridge, isolated_api_storage, code):
    context = bridge.authenticate(fake_request())
    repo = isolated_api_storage.scoped(context)
    runtime, version = repo.load_runtime('withdrawn-beta', CreativeRole.GENERAL)
    bridge.validate_session.side_effect = CopilotAccessError(code)
    with pytest.raises(CopilotAccessError):
        repo.save_turn('withdrawn-beta', runtime, 'synthetic task', 'rejected provisional answer', version)
    with bridge.factory() as db:
        assert db.scalar(select(func.count()).select_from(ChatMessageModel)) == 0
    bridge.validate_session.side_effect = None
    assert bridge.authenticate(fake_request()).user_id == context.user_id


def test_backend_disable_is_rechecked_before_final_save(bridge, isolated_api_storage):
    context = bridge.authenticate(fake_request())
    repo = isolated_api_storage.scoped(context)
    runtime, version = repo.load_runtime('disabled-save', CreativeRole.GENERAL)
    bridge.settings.copilot_enabled = False
    with pytest.raises(CopilotAccessError, match='temporarily disabled'):
        repo.save_turn('disabled-save', runtime, 'synthetic task', 'answer', version)
    with repo.session_factory() as db:
        assert db.query(ChatMessageModel).count() == 0
