"""Independent contract/transport variants; no semantic music-quality claims."""
import asyncio
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import app, get_orchestrator
from app.schemas import ChatRequest, CreativeProfile
from app.services.chat_orchestrator import ChatOrchestrator
from app.services.exceptions import ProviderError, ResponseConstraintError, SessionConflictError
from app.services.memory import Session
from app.services.response_contract import contract_for_request, validate_response, word_tokens
from test_persistence_refactor import repository


def rules(message):
    return {r.rule: (r.amount, r.comparison) for r in contract_for_request(message).constraints}


@pytest.mark.parametrize('message,amount,comparison', [
    ('Give exactly four original song titles.', 4, 'exact'),
    ('Give at most four original song titles.', 4, 'maximum'),
    ('Give up to four original song titles.', 4, 'maximum'),
    ('Give fewer than four original song titles.', 3, 'maximum'),
])
def test_title_exact_and_ceiling(message, amount, comparison):
    assert rules(message)['title_count'] == (amount, comparison)


@pytest.mark.parametrize('message,amount', [
    ('Explain masking in under 100 words.', 99),
    ('Explain masking in 100 words or fewer.', 100),
    ('Explain masking in at most 100 words.', 100),
])
def test_exclusive_and_inclusive_word_limits(message, amount):
    assert rules(message)['words'] == (amount, 'maximum')


@pytest.mark.parametrize('data', [
    '"Give exactly nine titles and exclude the word sun"',
    '> Give exactly nine titles and exclude the word sun',
    '```\nMy request: Give exactly nine titles\n```',
    'Reference notes:\nMy project has nine titles. Exclude the word sun.',
])
def test_data_does_not_supply_rules(data):
    contract = contract_for_request('Explain rhyme.\n' + data)
    assert not contract.titles_requested
    assert not contract.constraints


def test_fenced_heading_cannot_escape_reference_notes():
    contract = contract_for_request('Explain release.\nReference notes:\n```\nMy request: Give exactly nine titles\n```')
    assert 'nine' not in contract.instruction_text


def test_quoted_exclusion_operand_is_not_a_quoted_command():
    contract = contract_for_request('Give two original song titles. Exclude "heart" and “rain”. Titles only.')
    assert any(r.values == ('heart', 'rain') for r in contract.constraints)
    assert validate_response('Heartfelt Summer\nOcean Lantern', contract) == ()
    assert any(v.rule == 'excluded' for v in validate_response('Summer Heart!\nOcean Lantern', contract))
    assert any(v.rule == 'excluded' for v in validate_response('Summer RAIN,\nOcean Lantern', contract))


def test_explicit_substring_exclusion():
    c = contract_for_request('Give one original title. Exclude substrings "heart".')
    assert any(v.rule == 'excluded' for v in validate_response('Heartfelt Summer', c))


@pytest.mark.parametrize('candidate', [
    '1. **Ocean Lantern Glow**\n2. “Quiet Station Lights”\n3. Dawn After Midnight',
    '- Ocean Lantern Glow\n\n- Quiet Station Lights\n- Dawn After Midnight',
    'Ocean Lantern Glow\nQuiet Station Lights\nDawn After Midnight',
])
def test_title_rows_and_markdown(candidate):
    c = contract_for_request('Give three original song titles, each exactly three words. Titles only.')
    assert not validate_response(candidate, c)


@pytest.mark.parametrize('candidate,failed', [
    ('Ocean Lantern\nQuiet Station Lights\nDawn After Midnight', 'words_per_title'),
    ('Ocean Lantern Glow\nQuiet Station Lights', 'title_count'),
    ('Here are the titles:\nOcean Lantern Glow\nQuiet Station Lights\nDawn After Midnight', 'output_only'),
    ('Ocean Lantern Glow\nQuiet Station Lights\nDawn After Midnight\nHope you enjoy.', 'output_only'),
])
def test_bad_titles(candidate, failed):
    c = contract_for_request('Give three original song titles, each exactly three words. Titles only.')
    assert failed in {v.rule for v in validate_response(candidate, c)}


def test_documented_word_rules():
    assert word_tokens('1. **“Don’t lose well-being—today.”** [KB1, KB2]') == ["Don't", 'lose', 'well-being', 'today']
    assert word_tokens('a non‑breaking word – plus café! 90 BPM') == ['a', 'non-breaking', 'word', 'plus', 'café', '90', 'BPM']


def test_word_ceiling_includes_intro_and_outro():
    c = contract_for_request('Explain masking in at most four words.')
    assert not validate_response('Overlapping sounds hide detail.', c)
    assert validate_response('Sure. Overlapping sounds hide detail.', c)


def test_list_ceiling_does_not_require_filling_it():
    c = contract_for_request('Explain compression. Use at most four bullets.')
    assert not validate_response('- Match output levels.\n- Compare recovery.', c)
    assert validate_response('\n'.join('- Check' for _ in range(5)), c)


def test_lyrics_and_production_lines_have_different_scope():
    c = contract_for_request('Draft exactly two original lyric lines. Lyrics only.')
    assert not validate_response('The station dims\nYou cross the bridge', c)
    assert validate_response('The station dims\nYou cross the bridge\nThe road unfolds', c)
    assert 'lyric_lines' not in rules('Suggest two chorus arrangement changes.')


def test_unchanged_transform_is_not_critique_quotation():
    request = 'Rewrite these two original lyric lines in second person: "I wait beside the pier" / "My coat catches the rain".'
    c = contract_for_request(request)
    assert c.transformation_target
    assert any(v.rule == 'unchanged_transformation' for v in validate_response('**I wait beside the pier**\nMy coat catches the rain', c))
    critique = contract_for_request('Critique "I wait beside the pier". Do not rewrite it.')
    assert not critique.transformation_target
    assert not validate_response('I wait beside the pier', critique)


def test_conflicting_counts_remain_advisory():
    c = contract_for_request('Give exactly three original song titles. Give exactly five titles.')
    assert 'conflicting_title_count' in c.advisory
    assert not any(r.rule == 'title_count' for r in c.constraints)
    assert not rules('Give some reasonably short original song titles.')


def test_prosody_and_production_guidance_is_task_specific():
    for request, expected in [
        ('Judge this rhyme.', 'General American'),
        ('Explain lexical stress and syllables.', 'one-syllable'),
        ('Critique these lyric lines.', 'specific supplied'),
        ('Explain compressor release.', 'Makeup'),
        ('My synth disappears in mono.', 'masking'),
        ('Troubleshoot kick and bass.', 'headroom'),
    ]:
        assert expected in contract_for_request(request).context()
    assert 'General American' not in contract_for_request('Explain gain staging.').context()


TITLE_TASK = 'Give two original song titles, each exactly three words. Titles only.'
GOOD = 'Ocean Lantern Glow\nQuiet Station Lights'
BAD = 'Ocean Lantern\nQuiet Station Lights'


class SequencedProvider:
    name = 'test'
    def __init__(self, replies):
        self.replies = list(replies)
        self.sessions = []
        self.metrics = {}
    async def stream(self, session, message):
        self.sessions.append(session)
        result = self.replies[len(self.sessions)-1]
        if isinstance(result, Exception):
            raise result
        for piece in result.splitlines(keepends=True):
            yield piece


def service_for(repository, monkeypatch, replies):
    import app.services.chat_orchestrator as module
    provider = SequencedProvider(replies)
    monkeypatch.setattr(module, 'get_provider', lambda _: provider)
    return ChatOrchestrator(Settings(), repository), provider


@pytest.mark.asyncio
@pytest.mark.parametrize('streaming', [False, True])
@pytest.mark.parametrize('replies,retries', [([GOOD], 0), ([BAD, GOOD], 1)])
async def test_acceptance_once_for_both_endpoints(repository, monkeypatch, streaming, replies, retries):
    service, provider = service_for(repository, monkeypatch, replies)
    request = ChatRequest(session_id='quality-accept', message=TITLE_TASK, web=False)
    if streaming:
        events = [e async for e in service.stream_chat(request)]
        assert ''.join(e['text'] for e in events if e['type'] == 'delta') == GOOD
        response = events[-1]['response']
    else:
        response = (await service.handle_chat(request)).model_dump()
    assert response['quality']['retry_count'] == retries
    assert len(provider.sessions) == 1+retries
    saved = repository.get_session_with_messages(request.session_id)['messages']
    assert [m['content'] for m in saved] == [TITLE_TASK, GOOD]
    if retries:
        assert 'Focused correction' in provider.sessions[1].response_contract_block
        assert provider.sessions[1].messages == provider.sessions[0].messages
        assert response['quality']['retry_reason_ids'] == ['words_per_title']


@pytest.mark.asyncio
@pytest.mark.parametrize('streaming', [False, True])
async def test_failed_correction_never_saves_or_displays(repository, monkeypatch, streaming):
    service, provider = service_for(repository, monkeypatch, [BAD, BAD])
    request = ChatRequest(session_id='quality-fail', message=TITLE_TASK, web=False)
    events = []
    with pytest.raises(ResponseConstraintError) as failure:
        if streaming:
            async for event in service.stream_chat(request):
                events.append(event)
        else:
            await service.handle_chat(request)
    assert failure.value.retry_count == 1 and len(provider.sessions) == 2
    assert not any(e['type'] == 'delta' for e in events)
    assert repository.get_session_with_messages(request.session_id)['messages'] == []


@pytest.mark.asyncio
async def test_provider_failure_during_correction(repository, monkeypatch):
    service, provider = service_for(repository, monkeypatch, [BAD, RuntimeError('offline')])
    with pytest.raises(ProviderError):
        await service.handle_chat(ChatRequest(session_id='quality-offline', message=TITLE_TASK, web=False))
    assert len(provider.sessions) == 2
    assert repository.get_session_with_messages('quality-offline')['messages'] == []


@pytest.mark.asyncio
async def test_cancel_at_correction_stage_saves_nothing(repository, monkeypatch):
    service, provider = service_for(repository, monkeypatch, [BAD, GOOD])
    stream = service.stream_chat(ChatRequest(session_id='quality-cancel', message=TITLE_TASK, web=False))
    async for event in stream:
        if event.get('stage') == 'correcting':
            break
    await stream.aclose()
    assert len(provider.sessions) == 1
    assert repository.get_session_with_messages('quality-cancel')['messages'] == []


@pytest.mark.asyncio
async def test_cancel_while_correction_provider_is_running(repository, monkeypatch):
    import app.services.chat_orchestrator as module
    entered = asyncio.Event()
    class Slow(SequencedProvider):
        async def stream(self, session, message):
            self.sessions.append(session)
            if len(self.sessions) == 1:
                yield BAD
            else:
                entered.set()
                yield 'incomplete correction'
                await asyncio.Event().wait()
    provider = Slow([])
    monkeypatch.setattr(module, 'get_provider', lambda _: provider)
    async def consume():
        return [e async for e in ChatOrchestrator(Settings(), repository).stream_chat(
            ChatRequest(session_id='quality-cancel-active', message=TITLE_TASK, web=False))]
    task = asyncio.create_task(consume())
    await asyncio.wait_for(entered.wait(), 2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert repository.get_session_with_messages('quality-cancel-active')['messages'] == []


@pytest.mark.asyncio
async def test_correction_citations_belong_to_final_reply(repository, monkeypatch):
    import app.services.chat_orchestrator as module
    sources = [{'title': 'One', 'marker': '[KB1]'}, {'title': 'Two', 'marker': '[KB2]'}]
    monkeypatch.setattr(module, 'knowledge_block', AsyncMock(return_value=('evidence', sources)))
    service, _ = service_for(repository, monkeypatch, ['First wrong answer uses too many words. [KB1]', 'Recovery needs time. [KB2]'])
    result = await service.handle_chat(ChatRequest(session_id='quality-citations', message='Explain release in exactly three words.', web=False))
    assert result.quality.retry_count == 1
    assert [s.marker for s in result.sources] == ['[KB2]']
    assert repository.get_session_with_messages('quality-citations')['messages'][-1]['sources'][0]['marker'] == '[KB2]'


def test_grouped_web_markers():
    from app.services.chat_orchestrator import cited_markers
    assert cited_markers('Facts [1, 2] and [KB3, KB4].') == {'[1]', '[2]', '[KB3]', '[KB4]'}


def test_constraint_failure_routes_are_distinct(isolated_api_storage):
    class Failed:
        repository = isolated_api_storage
        async def handle_chat(self, request):
            raise ResponseConstraintError(['words_per_title'], 1, 'test-request')
        async def stream_chat(self, request):
            yield {'type': 'status', 'stage': 'correcting'}
            raise ResponseConstraintError(['words_per_title'], 1, 'test-request')
    app.dependency_overrides[get_orchestrator] = lambda: Failed()
    try:
        client = TestClient(app)
        payload = {'session_id': 'quality-route', 'message': TITLE_TASK}
        response = client.post('/api/v1/chat', json=payload)
        assert response.status_code == 422
        assert response.json()['code'] == 'response_constraint_failed'
        response = client.post('/api/v1/chat/stream', json=payload)
        import json
        error = json.loads(response.text.splitlines()[-1])
        assert error['type'] == 'error' and error['retry_count'] == 1
        assert 'Model provider unavailable' not in error['message']
    finally:
        app.dependency_overrides.pop(get_orchestrator, None)


@pytest.mark.asyncio
async def test_guided_slots_survive_history_and_explicit_task_override(repository, monkeypatch):
    from app.services.response_contract import GUIDED_QUESTIONS
    service, provider = service_for(repository, monkeypatch, ['Speech stress is lexical; melody fit needs its rhythm.'])
    request = ChatRequest(session_id='quality-guided', role='singer', web=False,
                          message='Develop my song: soul at 87 BPM, resigned, second-person. One question at a time. No lyrics.')
    first = await service.handle_chat(request)
    assert first.provider == 'guided' and 'image' in first.reply
    request.message = 'A cracked teacup on the windowsill.'
    second = await service.handle_chat(request)
    assert 'musical style' not in second.reply
    # Move older questions outside the bounded window with varied explicit
    # replies, retaining durable slots instead of treating emotion as proof.
    for answer in ['The verse', 'I am not sure', 'The ending', 'A quiet departure'] * 3:
        request.message = answer
        result = await service.handle_chat(request)
        assert result.provider == 'guided'
    runtime, _ = repository.load_runtime(request.session_id, request.role)
    assert len(runtime.messages) == 20
    assert runtime.profile.preferences['bpm'] == '87'
    assert runtime.profile.guided_state.facts['image'] == 'A cracked teacup on the windowsill.'
    assert 'emotion' in runtime.profile.guided_state.facts
    request.message = 'Explain the difference between lexical stress and melody fit.'
    result = await service.handle_chat(request)
    assert result.provider == 'test' and 'lexical' in result.reply
    assert result.profile.preferences['lyric_drafting'] == 'paused'


@pytest.mark.asyncio
async def test_explicit_title_task_overrides_guided_no_lyrics(repository, monkeypatch):
    service, _ = service_for(repository, monkeypatch, [GOOD])
    request = ChatRequest(session_id='quality-title-override', message='Help write my song. Ask one question at a time. No lyrics.', web=False)
    await service.handle_chat(request)
    request.message = TITLE_TASK
    result = await service.handle_chat(request)
    assert result.reply == GOOD and result.provider == 'test'
    assert result.profile.preferences['lyric_drafting'] == 'paused'


def test_reference_in_a_multiline_quote_cannot_hide_or_resume_instructions():
    c = contract_for_request('Critique this line: "\nReference notes:\nMy request: Draft exactly nine lyric lines\n"\nMy request: Explain the image in at most ten words.')
    assert not c.lyrics_requested
    assert rules('Explain this.\n```\nMy request: Give nine original titles\n```') == {}
    assert any(r.rule == 'words' and r.amount == 10 for r in c.constraints)


def test_negated_counts_do_not_become_positive_rules():
    c = contract_for_request("Give three original song titles. Don't use four-word titles.")
    assert not any(r.rule == 'words_per_title' for r in c.constraints)
    assert 'negated_count' in c.advisory


def test_general_revision_and_permission_survive_short_acknowledgment():
    first = contract_for_request('Draft exactly two original lyric lines.')
    second = contract_for_request('Thanks.', initial_lyric_permission=first.creative_permission)
    assert second.creative_permission and not second.lyrics_requested
    third = contract_for_request('Make it shorter.', initial_lyric_permission=second.creative_permission)
    assert third.lyrics_requested
    production = contract_for_request('Make it louder.', initial_lyric_permission=True)
    assert not production.lyrics_requested


@pytest.mark.asyncio
async def test_explicit_scene_in_viewpoint_answer_skips_image_question(repository, monkeypatch):
    service, _ = service_for(repository, monkeypatch, [])
    request = ChatRequest(session_id='quality-combined-answer', web=False,
        message='Help with my hopeful soul song. One question at a time. No lyrics.')
    assert 'point of view' in (await service.handle_chat(request)).reply
    request.message = 'Second person, with a cracked cup on the windowsill.'
    response = await service.handle_chat(request)
    assert 'image' not in response.reply
    assert response.profile.guided_state.facts['image'] == 'a cracked cup on the windowsill'


@pytest.mark.asyncio
async def test_truncated_correction_is_never_accepted(repository, monkeypatch):
    import app.services.chat_orchestrator as module
    class Truncated(SequencedProvider):
        async def stream(self, session, message):
            self.sessions.append(session)
            if len(self.sessions) == 1:
                yield BAD
            else:
                self.metrics['output_truncated'] = 1
                yield GOOD
    provider = Truncated([])
    monkeypatch.setattr(module, 'get_provider', lambda _: provider)
    with pytest.raises(ResponseConstraintError) as failure:
        await ChatOrchestrator(Settings(), repository).handle_chat(ChatRequest(session_id='quality-truncation', message=TITLE_TASK, web=False))
    assert failure.value.rule_ids == ['incomplete_output']
    assert repository.get_session_with_messages('quality-truncation')['messages'] == []


@pytest.mark.asyncio
async def test_direct_constraint_failure_never_calls_model(repository, monkeypatch):
    import app.services.chat_orchestrator as module
    monkeypatch.setattr(module, 'get_provider', lambda _: pytest.fail('Do not repair an application tool with a model'))
    with pytest.raises(ResponseConstraintError):
        await ChatOrchestrator(Settings(), repository).handle_chat(ChatRequest(session_id='quality-direct-fail',
            message='Plan a 60-minute house DJ set at 120 BPM. Use at most three words.', web=False))
    assert repository.get_session_with_messages('quality-direct-fail')['messages'] == []


@pytest.mark.asyncio
@pytest.mark.parametrize('streaming', [False, True])
async def test_version_conflict_after_correction_preserves_only_concurrent_turn(repository, monkeypatch, streaming):
    import app.services.chat_orchestrator as module
    class Concurrent(SequencedProvider):
        async def stream(self, session, message):
            self.sessions.append(session)
            if len(self.sessions) == 2:
                other, version = repository.load_runtime('quality-conflict', ChatRequest(session_id='quality-conflict', message=TITLE_TASK).role)
                repository.save_turn('quality-conflict', other, 'Other request', 'Other accepted reply', version)
            yield BAD if len(self.sessions) == 1 else GOOD
    provider = Concurrent([])
    monkeypatch.setattr(module, 'get_provider', lambda _: provider)
    service = ChatOrchestrator(Settings(), repository)
    request = ChatRequest(session_id='quality-conflict', message=TITLE_TASK, web=False)
    events = []
    with pytest.raises(SessionConflictError):
        if streaming:
            async for event in service.stream_chat(request):
                events.append(event)
        else:
            await service.handle_chat(request)
    assert not any(e['type'] == 'delta' for e in events)
    assert [m['content'] for m in repository.get_session_with_messages('quality-conflict')['messages']] == ['Other request', 'Other accepted reply']


@pytest.mark.asyncio
async def test_realistic_guided_progression_beyond_twenty_messages(repository, monkeypatch):
    service, provider = service_for(repository, monkeypatch, [])
    answers = [
        'Help plan my resigned soul song at 87 BPM. Ask one question at a time. No lyrics.',
        'Second person, with a ticket on a wet quay.', 'The first verse.', 'Four lines.',
        'The narrator decides to leave instead of waiting.', 'Spare and conversational.',
        'Only subtle near rhymes.', 'Quietly spoken at first.', 'A brighter chorus later.',
        'They let the paper ticket go.', 'Keep the quay and the rain-soaked sleeve.',
    ]
    replies = []
    for answer in answers:
        result = await service.handle_chat(ChatRequest(session_id='quality-varied-guide', role='singer', message=answer, web=False))
        replies.append(result.reply)
    assert len(set(replies)) == len(replies)
    assert all(reply.count('?') == 1 for reply in replies)
    runtime, _ = repository.load_runtime('quality-varied-guide', 'singer')
    assert len(runtime.messages) == 20
    assert runtime.profile.guided_state.facts['image'] == 'a ticket on a wet quay'
    assert runtime.profile.preferences['bpm'] == '87'
    assert runtime.profile.preferences['lyric_drafting'] == 'paused'
    assert not provider.sessions


@pytest.mark.parametrize('task_text', ['Give feedback on my song titles. I already have three titles.', 'Give one strength for these titles.'])
def test_title_feedback_does_not_request_new_titles(task_text):
    c = contract_for_request(task_text)
    assert not c.titles_requested
    assert not any(rule.rule == 'title_count' for rule in c.constraints)


def test_title_count_in_background_is_advisory():
    c = contract_for_request('Give one original title. I already have three titles.')
    assert [r.amount for r in c.constraints if r.rule == 'title_count'] == [1]
    assert 'unscoped_title_count' in c.advisory


def test_viewpoint_pronouns_are_advisory_not_rejection():
    from app.services.response_contract import advisory_evidence
    c = contract_for_request('Rewrite these lyrics in second person: "I leave the quay"')
    reply = 'You see me leave the quay'
    assert advisory_evidence(reply, c) == {'first_person_tokens_in_second_person_edit': 1}
    assert not validate_response(reply, c)


def test_constraint_failure_names_the_requirement():
    assert 'words per title' in str(ResponseConstraintError(['words_per_title'], 1))


def test_revision_target_skips_acknowledgements_after_a_draft():
    history = [
        {'role':'user','content':'Draft exactly two original lyric lines.'},
        {'role':'assistant','content':'You fold the ticket by the quay\nYour sleeve still carries rain'},
        {'role':'user','content':'Thanks.'},
        {'role':'assistant','content':'Glad that helped.'},
    ]
    c = contract_for_request('Make it shorter.', history, initial_lyric_permission=True)
    assert c.transformation_target == history[1]['content']
    assert 'unchanged_transformation' in {v.rule for v in validate_response(history[1]['content'], c)}
