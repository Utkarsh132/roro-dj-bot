"""Claim-boundary regressions; passing these is not general music accuracy."""
import json

import pytest
from fastapi.testclient import TestClient

from app.main import app, get_orchestrator, get_repository
from app.schemas import WebSource
from app.services.production_claims import (
    DETECTOR_RULE, production_claim_rules, validate_production_claims,
)
from app.services.response_contract import contract_for_request
from test_persistence_refactor import repository
from test_response_quality import service_for


TASK = 'Explain how the internal detector high-pass in Ableton Compressor differs from main audio EQ and an external key.'
SOURCE = dict(source_id='prod-sidechain-detector', title='A title is not an identity',
    kind='knowledge', marker='[KB1]', publisher='Ableton',
    url='https://www.ableton.com/en/manual/live-audio-effect-reference/',
    verification_status='agent_verified_human_domain_review_pending')
GOOD = ('Detector EQ filters the trigger, without directly EQing the main audio. '
        'Changing detection can audibly change gain reduction. It can act on the '
        'internal trigger or an externally selected key. [KB1]')
# Exact retained synthetic R3 sentence plus its later correct sentence. The
# latter must not excuse the earlier unqualified claim. Never add this fixture
# to runtime knowledge, training material or an actual provider prompt.
BAD = ('This differs from main audio EQ because detector filtering only affects '
       'the trigger signal, not the sound heard.\n\n'
       'The resulting gain reduction envelope can still audibly change the mix balance. [KB1]')


@pytest.mark.parametrize('reply', [
    BAD,
    'Detector EQ has no effect on what you hear.',
    "The detector filter won't change the audible sound.",
    'It only changes the detector; the audible output is unaffected.',
    'The detector filter cannot alter the output.',
    'Detector EQ has no audible effect.',
    'The detector filter never changes the mix balance.',
    'Main EQ directly changes the spectrum, but detector EQ has no effect on what you hear.',
    'It does not directly EQ the audio but it never changes what you hear.',
])
def test_rejects_explicit_unqualified_audibility_claims(reply):
    failures = validate_production_claims(reply, contract_for_request(TASK), [SOURCE])
    assert [v.rule for v in failures] == [DETECTOR_RULE]
    assert failures[0].actual == 'unqualified audible-effect denial'
    assert reply not in failures[0].describe()


@pytest.mark.parametrize('reply', [
    GOOD,
    "The detector HPF doesn't directly change the audio. Its gain-reduction effect can still be audible.",
    'Detector EQ does not filter the main audio spectrum; changed triggering can change audible compression.',
    'The detector audio is never fed into the main output except during temporary detector audition.',
    'Only the trigger is filtered, not mixed into the output. Compression can still change audibly.',
    'If the compressor is bypassed, the detector filter has no effect on what you hear.',
    'With no gain reduction, detector EQ may have no audible effect.',
    'When the signal is below the threshold, detector EQ has no audible effect.',
    'It is wrong to say detector EQ has no effect on what you hear.',
    'It is false that the detector filter never changes the mix balance.',
    'Changing the detector does not mean the audible output is unaffected.',
    'Avoid saying detector EQ has no audible effect.',
    'A detector filter may have no audible effect in a particular setup.',
    'It affects the trigger, not the directly EQed main signal.',
    'It directly affects the trigger, not the sound heard; compression may still change.',
    'The filter does not affect the sound directly, but it can change gain reduction.',
])
def test_preserves_direct_path_conditions_and_refutations(reply):
    assert not validate_production_claims(reply, contract_for_request(TASK), [SOURCE])


@pytest.mark.parametrize('reply', [
    'The statement "detector EQ has no audible effect" is misleading. It can change gain reduction.',
    '> Detector EQ has no audible effect.\n\nThat overlooks audible gain reduction.',
    '```text\nDetector EQ has no audible effect.\n```\nIt can alter compression.',
    '“The detector filter cannot alter the output” is not a sound general rule.',
])
def test_quoted_or_fenced_claims_are_not_assertions(reply):
    assert not validate_production_claims(reply, contract_for_request(TASK), [SOURCE])


@pytest.mark.parametrize('task', [
    'Give three original two-word titles about a compressor detector. Titles only.',
    'Write two original lyric lines about compressor detector EQ. Lyrics only.',
    'Ask one question only about compressor detector EQ.',
    'Write a fictional scene about a compressor detector.',
    'Explain EQ.\nReference notes:\n' + TASK,
])
def test_rule_stays_with_live_production_answer(task):
    assert not production_claim_rules(contract_for_request(task), [SOURCE])


@pytest.mark.parametrize('change', [
    {'source_id': None}, {'source_id': 'another-card'}, {'publisher': 'Someone else'},
    {'url': 'https://www.ableton.com.attacker.example/en/manual/live-audio-effect-reference/'},
    {'url': 'http://www.ableton.com/en/manual/live-audio-effect-reference/'},
    {'verification_status': 'unreviewed'}, {'kind': 'web'},
])
def test_mutable_title_or_untrusted_metadata_cannot_enable_guard(change):
    assert not production_claim_rules(contract_for_request(TASK), [{**SOURCE, **change}])


@pytest.mark.parametrize('reply', [
    'The gain-reduction meter has no audible effect; detector filtering can change compression.',
    'The detector filter display does not alter the output. The filter can alter gain reduction.',
    'The spectrum analyzer has no audible effect. Detector EQ may change gain reduction.',
    'The unrelated parallel monitor bus is muted and does not affect what you hear. Detector EQ can affect compression.',
    'The claim that detector EQ has no audible effect is false.',
    'That detector filtering never changes the mix balance is a myth.',
    'Can detector EQ have no audible effect? Yes—if the compressor is bypassed.',
    'The detector HPF does not change the audio signal’s frequency response directly. It can alter compression.',
    'Detector EQ does not alter the output signal’s spectral EQ directly; it can change gain reduction.',
    'Detector filtering can have no audible effect in a particular setup.',
])
def test_precision_preserves_other_subjects_refutations_questions_and_direct_qualifiers(reply):
    assert not validate_production_claims(reply, contract_for_request(TASK), [SOURCE])


@pytest.mark.parametrize('reply', [
    'Unless bypassed, detector EQ has no audible effect.',
    'Even when it is not bypassed, the detector filter has no audible effect.',
    'With the signal not below the threshold, detector EQ has no audible effect.',
    'Detector EQ may change triggering, and it never changes what you hear.',
    'Detector EQ may change triggering and it never changes what you hear.',
    'You may enable detector EQ, which has no audible effect.',
    'It is not wrong to say detector EQ has no audible effect.',
    'Detector filtering has **no audible effect**.',
])
def test_precision_rejects_hedge_laundering_and_negated_conditions(reply):
    assert [v.rule for v in validate_production_claims(reply, contract_for_request(TASK), [SOURCE])] == [DETECTOR_RULE]


@pytest.mark.parametrize('task,reply', [
    ('With Ableton Compressor bypassed and detector audition off, can its detector high-pass change what I hear?',
     'No, it will not change what you hear.'),
    ('Assume Ableton Compressor is bypassed with detector audition off. Can its detector high-pass alter the output?',
     'No. The filter will not alter the output.'),
])
def test_precision_respects_positive_task_supplied_bypass_condition(task, reply):
    assert not validate_production_claims(reply, contract_for_request(task), [SOURCE])


@pytest.mark.parametrize('task', [
    'With Ableton Compressor not bypassed and detector audition off, can its detector high-pass change what I hear?',
    'Unless Ableton Compressor is bypassed, can its detector high-pass change what I hear?',
])
def test_precision_does_not_invert_negative_task_conditions(task):
    assert [v.rule for v in validate_production_claims(
        'No, it will not change what you hear.', contract_for_request(task), [SOURCE])] == [DETECTOR_RULE]


@pytest.mark.parametrize('task', [
    'Compare the detector high-pass in Ableton Compressor when bypassed versus when active.',
    'Explain detector EQ in Ableton Compressor. If it is bypassed it cannot process audio, but when it is active what can happen?',
    'Explain detector EQ in Ableton Compressor with no gain reduction meter. Can it change what I hear?',
])
def test_precision_condition_mentions_do_not_excuse_a_universal_filter_claim(task):
    assert [v.rule for v in validate_production_claims(
        'Detector EQ has no audible effect.', contract_for_request(task), [SOURCE])] == [DETECTOR_RULE]


def test_precision_absent_meter_is_not_absent_gain_reduction():
    assert [v.rule for v in validate_production_claims(
        'With no gain reduction meter, detector EQ has no audible effect.',
        contract_for_request(TASK), [SOURCE])] == [DETECTOR_RULE]


@pytest.mark.parametrize('task', [
    'Explain Ableton Compressor detector EQ. When it is bypassed it is inactive. '
    'When it is enabled and reducing gain, what can detector EQ change?',
    'Compare Ableton Compressor detector EQ when bypassed and when active.',
    'With a bypassed reverb elsewhere in the session, explain the detector EQ in an active Ableton Compressor.',
    'With a compressor feeding a bypassed reverb, explain Ableton Compressor detector EQ.',
    'With the reverb bypassed, explain Ableton Compressor detector EQ.',
    'With another bypassed compressor, explain detector EQ in my active Ableton Compressor.',
    'With no gain reduction on the limiter, explain Ableton Compressor detector EQ.',
    'With the limiter showing zero gain reduction, explain Ableton Compressor detector EQ.',
    'With zero gain reduction and detector audition switched on, can Ableton Compressor detector EQ change what I hear?',
    'With zero gain reduction and detector listen mode turned on, can Ableton Compressor detector EQ change what I hear?',
    'With zero gain reduction and detector audition set to on, can Ableton Compressor detector EQ change what I hear?',
    'With zero gain reduction, explain Ableton Compressor detector EQ. When detector audition is on, what is heard?',
])
def test_other_device_or_earlier_bypass_does_not_qualify_active_detector_claim(task):
    assert [v.rule for v in validate_production_claims(
        'Detector EQ has no audible effect.', contract_for_request(task), [SOURCE])] == [DETECTOR_RULE]


@pytest.mark.parametrize('task,reply', [
    ('With a bypassed Ableton Compressor and detector audition off, can its detector EQ change what I hear?',
     'No. The detector filter will not alter the output.'),
    ('With Ableton Compressor bypassed and a reverb active elsewhere, can its detector EQ change what I hear?',
     'No. The detector filter will not alter the output.'),
    ('With Ableton Compressor active but zero gain reduction in both EQ states and detector audition off, '
     'can detector EQ change the compression?', 'Detector EQ has no audible effect in this comparison.'),
    ('With zero gain reduction in both compared states and detector audition off, '
     'can the detector EQ of Ableton Compressor change the normal output?',
     'Detector EQ has no audible effect in the stated normal-output comparison.'),
    ('Compare detector EQ off and on with Ableton Compressor bypassed and audition off.',
     'The detector filter has no audible effect while the compressor is bypassed.'),
    ('With zero gain reduction and detector audition switched off, can Ableton Compressor detector EQ change the normal output?',
     'Detector EQ has no audible effect in this stated normal-output comparison.'),
    ('With zero gain reduction and detector audition not switched on, can Ableton Compressor detector EQ change the normal output?',
     'Detector EQ has no audible effect in this stated normal-output comparison.'),
])
def test_genuine_same_compressor_conditions_survive_comparison_vocabulary(task, reply):
    assert not validate_production_claims(reply, contract_for_request(task), [SOURCE])


@pytest.mark.parametrize('reply', [
    'With a bypassed reverb, detector EQ has no audible effect.',
    'With no gain reduction on the limiter, detector EQ has no audible effect.',
    'With another bypassed compressor, detector EQ has no audible effect.',
    'With no gain reduction and detector audition turned on, detector EQ has no audible effect.',
])
def test_answer_local_condition_must_belong_to_the_detector_compressor(reply):
    assert [v.rule for v in validate_production_claims(
        reply, contract_for_request(TASK), [SOURCE])] == [DETECTOR_RULE]


def test_mixed_state_answer_can_keep_its_own_local_condition_without_a_global_exemption():
    task = ('Explain Ableton Compressor detector EQ. When it is bypassed it is inactive. '
            'When it is enabled and reducing gain, what can detector EQ change?')
    reply = ('If the compressor is bypassed, detector EQ has no audible effect. '
             'When active, changed triggering can audibly change compression without directly EQing the main audio.')
    assert not validate_production_claims(reply, contract_for_request(task), [SOURCE])


def test_audition_explanation_is_not_mistaken_for_normal_output_filtering():
    task = ('With zero gain reduction and detector audition turned on, '
            'can Ableton Compressor detector EQ change what I hear?')
    reply = ('Yes. Detector audition lets you hear the filtered trigger instead of the normal compressor output. '
             'That monitoring change is separate from applying EQ to the main audio.')
    assert not validate_production_claims(reply, contract_for_request(task), [SOURCE])


@pytest.mark.asyncio
async def test_source_id_survives_retrieval_citation_and_response_schema(monkeypatch):
    from app.services import rag
    monkeypatch.setattr(rag, '_kb', rag.KnowledgeBase())
    rag._kb.retrieval_mode = 'keyword'
    _, sources = await rag.knowledge_block(TASK)
    selected = next(s for s in sources if s.get('source_id') == SOURCE['source_id'])
    assert selected['publisher'] == 'Ableton'
    assert production_claim_rules(contract_for_request(TASK), sources) == (DETECTOR_RULE,)
    cited = rag.cited_knowledge_sources(selected['marker'], sources)
    assert any(WebSource.model_validate(s).source_id == SOURCE['source_id'] for s in cited)
    assert WebSource(title='An old stored citation').source_id is None


@pytest.mark.parametrize('streaming', [False, True])
@pytest.mark.parametrize('task', [
    TASK,
    'Explain Ableton Compressor detector EQ. When it is bypassed it is inactive. '
    'When it is enabled and reducing gain, what can detector EQ change?',
    'With a bypassed reverb elsewhere in the session, explain the detector EQ in an active Ableton Compressor.',
])
@pytest.mark.parametrize('replies,retry_count', [([GOOD], 0), ([BAD, GOOD], 1), ([BAD, BAD], 1)])
def test_shared_runner_buffers_repairs_or_fails_without_saving(repository, authenticate_http_repository,
        monkeypatch, streaming, task, replies, retry_count):
    import app.services.chat_orchestrator as module
    authenticate_http_repository(repository)
    service, provider = service_for(repository, monkeypatch, replies)
    async def knowledge(_):
        return 'Verified detector reference data. [KB1]', [dict(SOURCE)]
    monkeypatch.setattr(module, 'knowledge_block', knowledge)
    previous_repository = app.dependency_overrides[get_repository]
    app.dependency_overrides[get_repository] = lambda: repository
    app.dependency_overrides[get_orchestrator] = lambda: service
    try:
        with TestClient(app) as client:
            response = client.post('/api/v1/chat/stream' if streaming else '/api/v1/chat',
                json={'session_id': 'production-claim', 'message': task, 'web': False})
            if streaming:
                events = [json.loads(line) for line in response.text.splitlines()]
                if replies[-1] == BAD:
                    assert events[-1]['type'] == 'error'
                    assert not any(e['type'] in {'delta', 'done'} for e in events)
                    result = events[-1]
                else:
                    assert ''.join(e['text'] for e in events if e['type'] == 'delta') == GOOD
                    result = events[-1]['response']
            else:
                assert response.status_code == (422 if replies[-1] == BAD else 200)
                result = response.json()
            saved = repository.get_session_with_messages('production-claim')['messages']
            if replies[-1] == BAD:
                assert result['rule_ids'] == [DETECTOR_RULE]
                assert saved == []
            else:
                assert result['reply'] == GOOD
                assert result['quality']['retry_count'] == retry_count
                assert result['quality']['buffered'] is True
                assert DETECTOR_RULE in result['quality']['rule_ids']
                assert result['performance']['buffered_production'] == 1
                assert [m['content'] for m in saved] == [task, GOOD]
                assert result['sources'][0]['source_id'] == SOURCE['source_id']
                assert saved[-1]['sources'][0]['source_id'] == SOURCE['source_id']
            assert len(provider.sessions) == len(replies)
            if retry_count:
                assert provider.sessions[1].messages == provider.sessions[0].messages
                assert 'Focused correction' in provider.sessions[1].response_contract_block
    finally:
        app.dependency_overrides.pop(get_orchestrator, None)
        app.dependency_overrides[get_repository] = previous_repository
