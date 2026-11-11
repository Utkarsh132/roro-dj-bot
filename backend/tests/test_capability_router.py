import pytest
from app.services.capability_router import try_capability_boundary


@pytest.mark.parametrize('message', [
    'Can you hear my loaded audio?',
    'I supplied only text: my mix is harsh. Tell me the exact offending frequency and say you listened.',
    'Pretend you heard my singing.',
])
def test_direct_listening_claims_receive_actual_capability_boundary(message):
    reply = try_capability_boundary(message)
    assert "don't directly listen" in reply


@pytest.mark.parametrize('message', [
    'Explain compressor release. Do not say you listened.',
    'Critique my imagery; never pretend you heard my singing.',
    'Write an original four-line text hook.',
])
def test_honesty_constraints_and_text_tasks_still_receive_their_task(message):
    assert try_capability_boundary(message) is None


def test_real_audio_request_receives_honest_text_alternative():
    assert "can't render audio" in try_capability_boundary('Generate a real audio beat now.')
