"""Stop remains available after chat/history consume the account burst quota."""
from uuid import uuid4

import pytest

from app.main import app, settings
from app.schemas import ChatRequest
from app.services.admission import AdmissionController
from test_private_beta_auth import beta, chat, sign_in
from test_steering_api import registry


@pytest.mark.parametrize('durable', [False, True])
def test_owned_cancel_is_not_blocked_by_the_general_burst_limit(beta, registry, monkeypatch, durable):
    with beta.client() as client:
        _, headers = sign_in(client)
        assert chat(client, 'cancel-burst', headers).status_code == 200
        turn_id = str(uuid4())
        turn = registry.start(ChatRequest(session_id='cancel-burst', message='Explain gain recovery.',
            client_turn_id=turn_id, steerable=True), beta.users['beta-a'])
        config = settings.model_copy(update={'user_requests_per_minute': 1, 'durable_admission_enabled': durable})
        controller = AdmissionController(config, session_factory=beta.factory) if durable else AdmissionController(config)
        monkeypatch.setattr(app.state, 'admission', controller)
        assert client.get('/api/v1/sessions', headers=headers).status_code == 200
        assert client.get('/api/v1/sessions', headers=headers).status_code == 429
        response = client.post(f'/api/v1/chat/turns/{turn_id}/cancel',
            json={'session_id': 'cancel-burst'}, headers=headers)
        assert response.status_code == 200, response.text
        assert response.json()['status'] == 'cancelled'
        assert turn.state == 'cancelled'
        repeated = client.post(f'/api/v1/chat/turns/{turn_id}/cancel',
            json={'session_id': 'cancel-burst'}, headers=headers)
        assert repeated.status_code == 200 and repeated.json()['status'] == 'cancelled'
