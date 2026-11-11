"""Evidence/comparison checks, separate from semantic usefulness of model replies."""
import json
from pathlib import Path
from unittest.mock import AsyncMock
import pytest
from fastapi.testclient import TestClient
from app.config import Settings
from app.main import app, get_orchestrator
from app.schemas import ChatRequest
from app.services.chat_orchestrator import ChatOrchestrator
from app.services import pronunciation as p
from app.services.response_contract import contract_for_request, music_guidance
from test_persistence_refactor import repository


def evidence(text):
    contract = contract_for_request(text)
    return p.evidence_for_request(contract.active_request, contract.instruction_text)


@pytest.mark.parametrize('query', ['Do glass and pass rhyme?', 'Does "glass" rhyme with "pass"?', 'Are “glass” and “pass” perfect rhymes?', 'Compare the rhyme between glass and pass.'])
def test_pair_operands(query):
    e = evidence(query)
    assert [r['word'] for r in e['words']] == ['glass', 'pass']
    assert 'assumed' in e['accent']
    assert {c['label'] for c in e['comparisons']} == {'perfect'}
    assert e['comparisons'][0]['left_tail'] == ['AE1', 'S']


@pytest.mark.parametrize('variety,tail', [('Southern British English', ['ɑː', 's']), ('Received Pronunciation', ['ɑː', 's']), ('General American English', ['AE1', 'S'])])
def test_accent_evidence(variety, tail):
    e = evidence(f'Do glass and pass rhyme in {variety}?')
    assert e['comparisons'][0]['left_tail'] == e['comparisons'][0]['right_tail'] == tail
    assert e['comparisons'][0]['label'] == 'perfect'
    assert p.sources_for_evidence(e, 4)[0]['marker'] == '[KB4]'
    assert p.sources_for_evidence(e, 4)[0]['license']


@pytest.mark.parametrize('variety', ['British English', 'Scottish English', 'Australian English', 'Canadian accent', 'Indian English'])
def test_unsupported_variety_honest(variety):
    e = evidence(f'Do glass and pass rhyme in {variety}?')
    assert e['accent_key'] == 'unsupported'
    assert all(r['status'] == 'unsupported_accent' and not r['variants'] for r in e['words'])
    assert not e['comparisons']
    assert 'cannot verify' in p.render_pair(e, [])


def test_quoted_reference_is_not_directive():
    assert evidence('Critique this line: "Do glass and pass rhyme?"') is None
    assert evidence('Explain stress.\nReference notes:\nDo glass and pass rhyme?') is None
    assert evidence('Explain rhyme. "Do glass and pass rhyme?"') is None
    assert evidence('Explain rhyme.\n```\nDo glass and pass rhyme?\n```') is None


def test_heteronym_preserves_alternatives():
    e = evidence('Do read and red rhyme?')
    assert len(e['words'][0]['variants']) == 2
    assert len({c['label'] for c in e['comparisons']}) == 2
    assert 'depends on the pronunciation' in p.render_pair(e, p.sources_for_evidence(e, 1))


def test_no_target_repetition_in_suggestions():
    e = evidence('Suggest distinct rhymes for "heart".')
    assert 0 < len(e['suggestions']) <= 12
    assert 'heart' not in [r['word'] for r in e['suggestions']]
    assert all(any(p.compare_variants(a,b)['label'] == 'perfect' for a in e['words'][0]['variants'] for b in r['variants']) for r in e['suggestions'])


def test_identical_word_is_repetition():
    e = evidence('Do glass and glass rhyme?')
    assert {c['label'] for c in e['comparisons']} == {'repetition'}
    assert 'not a distinct new rhyme' in p.render_pair(e, p.sources_for_evidence(e, 1))


@pytest.mark.parametrize('query', ['Do flarpsnazzle and key rhyme?', 'Do cat and hat rhyme in RP?'])
def test_unknown_no_invented_phonemes(query):
    e = evidence(query)
    assert any(r['status'] == 'missing' and r['variants'] == [] for r in e['words'])
    assert not e['comparisons']


def test_source_failure(monkeypatch):
    monkeypatch.setattr(p, 'cmu_dictionary', lambda: (_ for _ in ()).throw(OSError('offline')))
    e = evidence('Do cat and hat rhyme?')
    assert all(r['status'] == 'source_unavailable' for r in e['words'])
    assert p.sources_for_evidence(e, 1) == []
    assert 'unavailable' in p.render_pair(e, [])


@pytest.mark.asyncio
@pytest.mark.parametrize('stream', [False, True])
async def test_both_endpoints_persist_evidence_once(repository, monkeypatch, stream, authenticate_http_repository):
    authenticate_http_repository(repository)
    import app.services.chat_orchestrator as module
    monkeypatch.setattr(module, 'get_provider', lambda _: pytest.fail('Pure pair judgments must not generate'))
    service = ChatOrchestrator(Settings(), repository)
    app.dependency_overrides[get_orchestrator] = lambda: service
    try:
        client = TestClient(app)
        result = client.post('/api/v1/chat' + ('/stream' if stream else ''), json={'session_id':'rhyme-test', 'message':'Do glass and pass rhyme in Southern British English?', 'web': False})
        assert result.status_code == 200
        response = next(e['response'] for e in map(json.loads,result.text.splitlines()) if e['type']=='done') if stream else result.json()
        assert response['provider'] == 'pronunciation'
        assert response['quality']['retry_count'] == 0
        assert response['pronunciation']['comparisons'][0]['label'] == 'perfect'
        stored = repository.get_session_with_messages('rhyme-test')['messages']
        assert len(stored) == 2
        assert stored[-1]['content'] == response['reply']
        assert stored[-1]['sources'] == response['sources']
        assert stored[-1]['sources'][0]['provenance']['entries'][0]['source_revision']
    finally:
        app.dependency_overrides.pop(get_orchestrator, None)


@pytest.mark.asyncio
async def test_compound_task_receives_evidence_in_existing_model_flow(repository, monkeypatch):
    import app.services.chat_orchestrator as module
    from app.services.chat import build_system_prompt
    seen = []
    class Provider:
        name = 'test'
        async def complete(self, session, message):
            prompt = build_system_prompt(session)
            seen.append(prompt)
            assert '"left_tail": ["ɑː", "s"]' in prompt
            return 'In RP, glass /ɡlɑːs/ and pass /pɑːs/ rhyme on /ɑːs/; class is another word. [KB1, KB2]'
    monkeypatch.setattr(module, 'get_provider', lambda _: Provider())
    monkeypatch.setattr(module, 'knowledge_block', AsyncMock(return_value=('', [])))
    r = await ChatOrchestrator(Settings(),repository).handle_chat(ChatRequest(session_id='rhyme-compound',message='Do glass and pass rhyme in RP? Also suggest a distinct word.',web=False))
    assert len(seen) == 1 and r.provider == 'test'
    assert len(r.sources) == 2
    assert 'Pronunciation evidence' not in repository.get_session_with_messages('rhyme-compound')['messages'][-1]['content']


@pytest.mark.parametrize('topic', ['My compressor swallows the next hit.', 'My pad disappears in mono.', 'Kick and bass clash.', 'My mix is clipping.', 'My drums sound stiff.'])
def test_compact_first_reply_guidance_includes_fair_test(topic):
    # Prompt presence is advisory evidence, not proof of the model's answer.
    guidance = ' '.join(music_guidance(contract_for_request(topic)))
    assert 'first' in guidance.lower()
    assert 'perceived loudness' in guidance
    assert 'output trim' in guidance or 'monitor attenuation' in guidance
    assert 'headroom' in guidance


def test_music_guidance_does_not_leak_to_lyrics():
    text = ' '.join(music_guidance(contract_for_request('Critique my lyric about a record release. No lyrics.')))
    assert 'Compression first' not in text

HELDOUT = json.loads((Path(__file__).resolve().parents[1] / 'evaluation/craft-heldout-2026-10-08.json').read_text())
@pytest.mark.parametrize('case', [c for c in HELDOUT['cases'] if c.get('expected_labels')], ids=lambda c: c['id'])
def test_heldout_labels_justify_their_reference_tails(case):
    e = evidence(case['prompt'])
    assert {c['label'] for c in e['comparisons']} == set(case['expected_labels'])
    assert case['expected_evidence_reason']
    assert all(r['source_url'] and r['variants'] for r in e['words'])

@pytest.mark.asyncio
@pytest.mark.parametrize('question', ['Do glass and pass rhyme in RP?', 'Does "glass" rhyme with "pass" in RP?'])
async def test_direct_rhyme_overrides_guided_without_enabling_lyrics(repository, question, monkeypatch):
    import app.services.chat_orchestrator as module
    monkeypatch.setattr(module, 'get_provider', lambda _: pytest.fail('Factual pair must not generate'))
    service = ChatOrchestrator(Settings(model_provider='fallback'), repository)
    seed = await service.handle_chat(ChatRequest(session_id='guided-rhyme',message='Develop my lyric. Ask one question at a time. No lyrics.',web=False))
    assert seed.provider == 'guided'
    answer = await service.handle_chat(ChatRequest(session_id='guided-rhyme',message=question,web=False))
    assert answer.provider == 'pronunciation'
    assert answer.profile.preferences['lyric_drafting'] == 'paused'
    assert answer.profile.preferences['guided_questions'] == 'on'
    assert 'perfect' in answer.reply

@pytest.mark.parametrize('text', ['Do cat and hat rhyme in Yorkshire English?', 'Do cat and hat rhyme in French?', 'Do cat and hat rhyme in RP and General American English?'])
def test_uncovered_or_conflicting_variety_is_not_silently_american(text):
    assert evidence(text)['accent_key'] == 'unsupported'
