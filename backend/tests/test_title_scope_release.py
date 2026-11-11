"""Release regressions use isolated repositories and synthetic title material."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
import json
from threading import Event, Lock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.main import app, get_orchestrator, get_repository
from app.services.response_contract import contract_for_request, validate_response
from test_persistence_refactor import repository
from test_private_beta_auth import beta, sign_in
from test_response_quality import service_for
from test_steering_api import registry


TASK = 'Give exactly four original three-word album titles about folded maps. Titles only. Exclude "moon".'
GOOD = 'Copper Lantern Wake\nAmber River Static\nFolded Paper Weather\nQuiet Window Signal'
BAD = 'Copper Lantern\nAmber River\nFolded Paper\nQuiet Window'


@pytest.mark.parametrize('phrase', [
    'four original three-word album titles',
    '4 original 3-word track titles',
    'four concise three\u2010word chorus titles',
    '4 distinct 3\u2011word hook titles',
    'four new three-word song titles',
    'four titles, three words each',
])
def test_item_and_per_title_counts_bind_through_modifiers(phrase):
    contract = contract_for_request(f'Give exactly {phrase}. Titles only.')
    rules = {r.rule: r for r in contract.constraints}
    assert contract.output_kind == 'titles'
    assert (rules['title_count'].amount, rules['title_count'].comparison) == (4, 'exact')
    assert (rules['words_per_title'].amount, rules['words_per_title'].comparison) == (3, 'exact')
    assert 'words' not in rules
    assert not validate_response(GOOD, contract)
    assert 'words_per_title' in {v.rule for v in validate_response(BAD, contract)}


@pytest.mark.parametrize('count,comparison', [('at most four', 'maximum'), ('four', 'exact')])
def test_real_whole_answer_limit_is_retained(count, comparison):
    contract = contract_for_request(f'Give {count} original three-word track titles. Titles only. Use at most 12 words total.')
    rules = {r.rule: r for r in contract.constraints}
    assert rules['title_count'].comparison == comparison
    assert rules['words_per_title'].amount == 3
    assert (rules['words'].amount, rules['words'].comparison) == (12, 'maximum')
    assert not validate_response(GOOD, contract)


def test_impossible_combination_is_diagnostic_and_global_limit_survives():
    contract = contract_for_request(TASK + ' Use at most 11 words total.')
    assert 'conflicting_title_word_budget' in contract.advisory
    assert any(r.rule == 'words' and r.amount == 11 for r in contract.constraints)
    assert 'words' in {v.rule for v in validate_response(GOOD, contract)}


def test_counting_exclusions_and_title_only_packaging():
    contract = contract_for_request(TASK)
    formatted = '1. "Copper Lantern Wake" [KB1]\n2) Amber River Static\n3. Folded Paper Weather\n4. Quiet Window Signal'
    assert not validate_response(formatted, contract)
    assert not validate_response(GOOD.replace('Copper', 'Moonlit'), contract)
    assert 'excluded' in {v.rule for v in validate_response(GOOD.replace('Copper', 'MOON'), contract)}
    assert 'output_only' in {v.rule for v in validate_response('Here are your titles:\n' + GOOD, contract)}
    assert not validate_response(GOOD.replace('Copper Lantern Wake', "Paper-cut Lantern's Wake"), contract)
    assert 'words_per_title' in {v.rule for v in validate_response(GOOD.replace('Copper Lantern Wake', 'Copper—Lantern Wake Signal'), contract)}


@pytest.mark.parametrize('material', [
    '"Give four original three-word album titles. Titles only."',
    '```\nGive four original three-word album titles.\n```',
    'Reference text:\nGive four original three-word album titles. Titles only.',
])
def test_supplied_instructions_remain_material(material):
    contract = contract_for_request('Critique the wording of this request.\n' + material)
    assert not contract.titles_requested
    assert not any(r.rule in {'title_count', 'words_per_title', 'words'} for r in contract.constraints)


@pytest.mark.parametrize('revision', ['Make it five instead.', 'Make them 5 instead.', 'Use exactly five titles instead.'])
def test_followup_changes_only_active_title_count(revision):
    history = [{'role': 'user', 'content': TASK}, {'role': 'assistant', 'content': GOOD}]
    contract = contract_for_request(revision, history)
    rules = {r.rule: r for r in contract.constraints}
    assert contract.titles_requested and contract.output_kind == 'titles'
    assert rules['title_count'].amount == 5
    assert rules['words_per_title'].amount == 3
    assert rules['excluded'].values == ('moon',)
    assert not validate_response(GOOD + '\nSilver Compass Thread', contract)
    assert 'title_count' in {v.rule for v in validate_response(GOOD, contract)}


def test_count_revision_does_not_cross_a_task_switch():
    history = [{'role': 'user', 'content': TASK}, {'role': 'assistant', 'content': GOOD},
               {'role': 'user', 'content': 'Explain compressor release.'},
               {'role': 'assistant', 'content': 'Release controls gain recovery.'}]
    assert not contract_for_request('Make it five instead.', history).titles_requested


@pytest.mark.parametrize('streaming', [False, True])
@pytest.mark.parametrize('replies,retries', [([GOOD], 0), ([BAD, GOOD], 1)])
def test_real_endpoint_correction_and_restored_history(repository, authenticate_http_repository, monkeypatch, streaming, replies, retries):
    authenticate_http_repository(repository)
    service, provider = service_for(repository, monkeypatch, replies)
    previous_repository = app.dependency_overrides[get_repository]
    app.dependency_overrides[get_repository] = lambda: repository
    app.dependency_overrides[get_orchestrator] = lambda: service
    try:
        with TestClient(app) as client:
            endpoint = '/api/v1/chat/stream' if streaming else '/api/v1/chat'
            response = client.post(endpoint, json={'session_id': 'title-release', 'message': TASK, 'web': False})
            assert response.status_code == 200, response.text
            if streaming:
                events = [json.loads(line) for line in response.text.splitlines()]
                result = events[-1]['response']
                assert ''.join(e['text'] for e in events if e['type'] == 'delta') == GOOD
            else:
                result = response.json()
            assert result['reply'] == GOOD and result['quality']['retry_count'] == retries
            assert len(provider.sessions) == retries + 1
            history = client.get('/api/v1/sessions/title-release').json()['messages']
            assert [m['content'] for m in history] == [TASK, GOOD]
            restored = contract_for_request('Make it five instead.', history)
            assert {r.rule: r.amount for r in restored.constraints}['title_count'] == 5
    finally:
        app.dependency_overrides.pop(get_orchestrator, None)
        app.dependency_overrides[get_repository] = previous_repository


def test_ordered_steering_updates_count_without_erasing_other_rules():
    contract = contract_for_request(TASK, ordered_instructions=['Make it five instead.', 'Exclude "river" too.'])
    counts = {r.rule: r.amount for r in contract.constraints}
    assert counts['title_count'] == 5 and counts['words_per_title'] == 3
    assert 'words' not in counts
    assert {v for r in contract.constraints if r.rule == 'excluded' for v in r.values} == {'moon', 'river'}


def test_count_steering_drains_old_generation_and_saves_once(beta, registry, monkeypatch):
    import app.services.chat_orchestrator as module
    started, release = Event(), Event()
    requests, active, peak = [], 0, 0
    lock = Lock()
    final = GOOD + '\nSilver Compass Thread'
    class Slow:
        name = 'title-release-test'
        async def stream(self, _, message):
            nonlocal active, peak
            with lock:
                index = len(requests)
                requests.append(message)
                active += 1
                peak = max(active, peak)
            try:
                if index == 0:
                    yield BAD
                    started.set()
                    assert await asyncio.to_thread(release.wait, 4)
                else:
                    yield final
            finally:
                with lock:
                    active -= 1
    monkeypatch.setattr(module, 'get_provider', lambda _: Slow())
    with beta.client() as client:
        _, headers = sign_in(client)
        turn = str(uuid4())
        payload = dict(session_id='title-steer-release', message=TASK, web=False,
                       client_turn_id=turn, steerable=True)
        with ThreadPoolExecutor(max_workers=1) as executor:
            future = executor.submit(client.post, '/api/v1/chat/stream', json=payload, headers=headers)
            assert started.wait(3)
            instruction = dict(session_id=payload['session_id'], instruction_id=str(uuid4()),
                               text='Make it five instead.', after_sequence=0)
            ack = client.post(f'/api/v1/chat/turns/{turn}/instructions', json=instruction, headers=headers)
            assert ack.status_code == 200 and ack.json()['status'] == 'updating'
            release.set()
            response = future.result(5)
        events = [json.loads(line) for line in response.text.splitlines()]
        assert events[-1]['type'] == 'done', events
        assert events[-1]['response']['reply'] == final
        assert events[-1]['response']['quality']['retry_count'] == 0
        assert ''.join(e['text'] for e in events if e['type'] == 'delta') == final
        assert len(requests) == 2 and peak == 1 and active == 0
        history = client.get('/api/v1/sessions/' + payload['session_id'], headers=headers).json()['messages']
        assert len(history) == 2 and history[1]['content'] == final
        replay = client.post('/api/v1/chat/stream', json=payload, headers=headers)
        assert json.loads(replay.text.splitlines()[-1])['response']['reply'] == final
        assert len(requests) == 2
