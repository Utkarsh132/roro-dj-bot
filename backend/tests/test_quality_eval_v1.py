"""Evaluation harness regressions. All HTTP uses an offline MockTransport."""
import asyncio
import copy
import hashlib
import json
import os
from pathlib import Path

import httpx
import pytest

from scripts import evaluate_quality_v1 as q


def suite_and_hash():
    return q.load_suite(), q.sha(q.DEFAULT_SUITE)


def record(case, index, arm, suite_hash, *, outcome='accepted', reply='A synthetic answer.'):
    return {'case_id': case['id'], 'turn_index': index, 'category': case['category'], 'arm': arm,
        'suite_sha256': suite_hash, 'outcome': outcome, 'arm_manifest': {'arm': arm},
        'response': {'reply': reply, 'quality': {'retry_count': 0}, 'performance': {}},
        'mechanical': {'contract_rule_violations': []},
        'stored_readback': {'accepted_reply_matches': True, 'accepted_sources_match': True, 'exact_turn_count': True},
        'request_complete_ms': 100, 'api_first_delta_ms': 80}


def all_rows(suite, suite_hash, arm):
    return [record(c, i, arm, suite_hash) for c in suite['cases'] for i in range(len(c['turns']))]


def review(rows, suite_hash, capture_hash, *, score=2):
    return {'suite_sha256': suite_hash, 'capture_sha256': capture_hash, 'reviewer': 'offline-test-reviewer',
        'independent_domain_review': False, 'turns': [{'case_id': r['case_id'], 'turn_index': r['turn_index'],
            'status': 'pass' if score == 2 else 'partial', 'scores': {d: score for d in q.DIMENSIONS},
            'hard_failures': [], 'rationale': 'Offline assertion, not a model-quality claim.',
            'evidence_references': ['offline-fixture']} for r in rows if r['outcome'].startswith('accepted')]}


def test_frozen_suite_covers_every_requested_category_with_explicit_denominators():
    suite, digest = suite_and_hash()
    result = q.plan(suite, digest)
    assert len(suite['cases']) == 24 and len(q.turn_keys(suite)) == 28
    assert set(result['planned_category_cases']) == q.CATEGORIES
    assert all(value == 2 for value in result['planned_category_cases'].values())
    assert all(arm['unexecuted_turns'] == 28 for arm in result['arms'].values())
    assert not result['quality_improvement_demonstrated']
    assert not result['browser_25_second_goal_measured'] and not result['training_performed']


@pytest.mark.parametrize('url', ['https://example.com', 'http://localhost.evil:8000',
    'http://127.0.0.1:8080', 'http://localhost:3000', 'http://localhost:3000/api/dj-bot?x=1',
    'http://user:pass@127.0.0.1:8000', 'file:///tmp/local'])
def test_non_declared_origins_are_rejected(url):
    with pytest.raises(ValueError):
        q.loopback_base(url)


def test_loopback_api_and_existing_website_proxy_are_supported():
    assert q.loopback_base('http://127.0.0.1:8000/') == 'http://127.0.0.1:8000'
    assert q.loopback_base('http://localhost:3000/api/dj-bot') == 'http://localhost:3000/api/dj-bot'


def test_empty_or_partial_captures_cannot_become_quality_passes():
    suite, digest = suite_and_hash()
    result = q.compare(suite, digest, [], [])
    assert result['arms']['baseline']['unexecuted_turns'] == 28
    assert result['arms']['candidate']['unexecuted_turns'] == 28
    assert result['paired_reviewed_turns'] == 0
    assert not result['full_quality_acceptance_passed'] and not result['quality_improvement_demonstrated']


def test_completed_transport_without_semantic_review_remains_unreviewed():
    suite, digest = suite_and_hash()
    result = q.compare(suite, digest, all_rows(suite, digest, 'baseline'), all_rows(suite, digest, 'candidate'))
    assert result['arms']['candidate']['accepted_turns'] == 28
    assert result['arms']['candidate']['unreviewed_accepted_turns'] == 28
    assert not result['full_quality_acceptance_passed']


def test_review_evidence_hash_and_hard_failures_are_not_optional():
    suite, digest = suite_and_hash()
    rows = all_rows(suite, digest, 'candidate')
    good = review(rows, digest, 'capture')
    with pytest.raises(ValueError, match='different evidence'):
        q.validate_reviews(good, rows, digest, 'different')
    bad = copy.deepcopy(good)
    bad['turns'][0]['hard_failures'] = ['fabricated_audio_access']
    with pytest.raises(ValueError, match='Pass cannot hide'):
        q.validate_reviews(bad, rows, digest, 'capture')
    bad = copy.deepcopy(good)
    bad['turns'][0]['evidence_references'] = []
    with pytest.raises(ValueError, match='evidence'):
        q.validate_reviews(bad, rows, digest, 'capture')


def test_paired_results_require_complete_review_no_regression_and_actual_mechanical_acceptance():
    suite, digest = suite_and_hash()
    baseline, candidate = all_rows(suite, digest, 'baseline'), all_rows(suite, digest, 'candidate')
    rb, rc = review(baseline, digest, 'b', score=1), review(candidate, digest, 'c')
    result = q.compare(suite, digest, baseline, candidate, rb, rc, 'b', 'c')
    assert result['quality_improvement_demonstrated'] and result['full_quality_acceptance_passed']
    assert result['paired_score_improvements'] == 28 and result['paired_reviewed_turns'] == 28
    assert not result['automatic_activation_authorized']
    assert result['independent_domain_review'] == {'baseline': False, 'candidate': False}
    candidate[0]['stored_readback']['exact_turn_count'] = False
    result = q.compare(suite, digest, baseline, candidate, rb, rc, 'b', 'c')
    assert not result['full_quality_acceptance_passed'] and not result['quality_improvement_demonstrated']


@pytest.mark.parametrize('damage', ['format', 'truncated', 'steering', 'errors'])
def test_semantic_pass_cannot_override_failed_contract_truncation_steering_or_transport(damage):
    suite, digest = suite_and_hash()
    baseline, candidate = all_rows(suite, digest, 'baseline'), all_rows(suite, digest, 'candidate')
    if damage == 'format':candidate[0]['mechanical']['contract_rule_violations'] = ['list_items']
    elif damage == 'truncated':candidate[0]['response']['performance']['output_truncated'] = 1
    elif damage == 'steering':candidate[0]['outcome'] = 'accepted_needs_steering_review'
    else:candidate[0]['error_codes'] = ['readback_failure']
    result = q.compare(suite, digest, baseline, candidate,
        review(baseline, digest, 'b', score=1), review(candidate, digest, 'c'), 'b', 'c')
    assert not result['full_quality_acceptance_passed']


def test_failed_and_missing_turns_stay_in_denominator():
    suite, digest = suite_and_hash()
    baseline, candidate = all_rows(suite, digest, 'baseline'), all_rows(suite, digest, 'candidate')
    candidate[0]['outcome'] = 'failed'
    candidate.pop()
    result = q.compare(suite, digest, baseline, candidate)
    assert result['arms']['candidate']['failed_or_cancelled_turns'] == 1
    assert result['arms']['candidate']['unexecuted_turns'] == 1
    assert result['arms']['candidate']['accepted_turns'] == 26


def test_duplicate_or_drifted_arm_evidence_is_rejected():
    suite, digest = suite_and_hash()
    rows = all_rows(suite, digest, 'candidate')
    with pytest.raises(ValueError, match='Duplicate'):
        q.compare(suite, digest, [], rows + [rows[0]])
    rows[-1]['arm_manifest'] = {'arm': 'candidate', 'runtime_fingerprint': 'changed'}
    with pytest.raises(ValueError, match='changed within'):
        q.compare(suite, digest, [], rows)


def test_statistics_use_arithmetic_median_and_nearest_rank_p95():
    assert q.distribution([1, 2, 3, 100]) == {'n': 4, 'median': 2.5,
        'empirical_p95_nearest_rank': 100, 'worst': 100}


def test_grouped_citations_link_to_each_actual_returned_source():
    response = {'reply': 'A supplied fact [1, 2]. Another [KB1, KB2].',
        'sources': [{'marker': '[1]'}, {'marker': '[2]'}, {'marker': '[KB1]'}, {'marker': '[KB2]'}]}
    result = q.mechanical_review(response, 'Explain the supplied facts.', [])
    assert not result['unresolved_returned_citation_markers']
    response['sources'].pop()
    assert q.mechanical_review(response, 'Explain the supplied facts.', [])['unresolved_returned_citation_markers'] == ['[KB2]']


def test_live_numbered_rule_and_quoted_reference_use_application_contract():
    response = {'reply': '- First check.\n- Second check.'}
    result = q.mechanical_review(response, 'Give exactly two numbered steps. Steps only.', [])
    assert 'numbered_list' in result['contract_rule_violations']
    quoted = q.mechanical_review({'reply': 'The note asks for a numbered sequence.'},
        'Critique the clarity of this quoted note: "Give exactly two numbered steps. Steps only."', [])
    assert not quoted['contract_rule_violations']


def test_output_is_exclusive_private_and_never_overwrites_baseline(tmp_path):
    tmp_path.chmod(0o700)
    path = tmp_path / 'capture.json'
    q.write_new_json(path, {'executed': False})
    assert path.stat().st_mode & 0o777 == 0o600
    with pytest.raises(FileExistsError):q.write_new_json(path, {'executed': True})
    assert q.read_json(path) == {'executed': False}


def test_catalogue_and_audio_cases_are_explicit_opt_in_not_silently_skipped_as_passes(tmp_path):
    suite, digest = suite_and_hash()
    requested = [c for c in suite['cases'] if c.get('existing_catalogue') or c['id'] == 'audio-owned-stereo-boundaries']
    subset = {**suite, 'cases': requested}
    async def scenario():
        async def responder(request):
            assert request.method == 'GET' and request.url.path == '/api/v1/auth/me'
            return httpx.Response(200, json={'user': {'id': 'offline-owner'}})
        async with httpx.AsyncClient(transport=httpx.MockTransport(responder)) as client:
            return await q.capture(subset, digest, {'expected_owner_id': 'offline-owner', 'audio_bindings': {}},
                {'arm': 'baseline'}, 'http://127.0.0.1:8000', tmp_path/'offline.jsonl', client=client)
    rows = asyncio.run(scenario())
    assert len(rows) == 4 and all(r['outcome'] == 'unexecuted' for r in rows)
    assert {r['reason'] for r in rows} == {'existing_catalogue_network_not_authorized', 'owned_synthetic_audio_binding_missing'}


def test_fake_stream_success_and_readback_are_captured_without_retry():
    calls, session = [], 'offline-session'
    async def scenario():
        async def responder(request):
            calls.append((request.method, request.url.path))
            if request.method == 'POST':
                data = {'type': 'done', 'response': {'reply': 'A careful synthetic answer.', 'sources': [], 'quality': {'retry_count': 0}}}
                return httpx.Response(200, text=json.dumps({'type':'delta','text':'A careful synthetic answer.'})+'\n'+json.dumps(data)+'\n')
            return httpx.Response(200, json={'messages': [{'content':'Explain a reversible check.'},
                {'content':'A careful synthetic answer.','sources':[]}]})
        async with httpx.AsyncClient(transport=httpx.MockTransport(responder)) as client:
            return await q.capture_turn(client, 'http://127.0.0.1:8000', {'role':'producer'},
                {'message':'Explain a reversible check.'}, session, [], {})
    result = asyncio.run(scenario())
    assert result['outcome'] == 'accepted' and result['stored_readback']['exact_turn_count']
    assert result['stored_readback']['accepted_reply_matches']
    assert calls == [('POST','/api/v1/chat/stream'), ('GET','/api/v1/sessions/'+session)]
    assert not result['browser_paint_measured'] and not result['first_delta_is_meaningful']


def test_failed_stream_requests_cancellation_and_does_not_retry():
    paths=[]
    async def scenario():
        async def responder(request):
            paths.append(request.url.path)
            if request.url.path.endswith('/cancel'):return httpx.Response(200,json={'status':'cancelled'})
            return httpx.Response(200,text=json.dumps({'type':'error','code':'provider_unavailable'})+'\n')
        async with httpx.AsyncClient(transport=httpx.MockTransport(responder)) as client:
            return await q.capture_turn(client,'http://127.0.0.1:8000',{'role':'producer'},
                {'message':'Explain a check.'},'offline-session',[],{})
    result=asyncio.run(scenario())
    assert result['outcome']=='failed' and 'provider_unavailable' in result['error_codes']
    assert len(paths)==2 and paths[0]=='/api/v1/chat/stream' and paths[-1].endswith('/cancel')
    assert result['native_settlement_confirmed_by_harness'] is False


def test_full_set_remains_outside_existing_training_and_runtime_knowledge():
    suite,_=suite_and_hash()
    prompts={turn['message'].strip().casefold()for case in suite['cases']for turn in case['turns']}
    training=q.BACKEND/'training'
    for file in training.glob('data*/**/*.jsonl'):
        for line in file.read_text().splitlines():
            row=json.loads(line)
            assert not prompts.intersection(m.get('content','').strip().casefold()for m in row.get('messages',[])if m.get('role')=='user')
    for file in (q.BACKEND/'app/knowledge_base').glob('*.md'):
        text=file.read_text().casefold()
        assert not any(prompt in text for prompt in prompts)
