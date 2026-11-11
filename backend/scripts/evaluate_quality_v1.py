"""Versioned held-out quality capture, offline planning and paired review.

Nothing runs on import. Capture requires --execute, a private disposable-owner
binding and a frozen arm manifest. It never starts a model, trains, changes
serving settings, deletes data or uses a production origin. API delta timing is
not browser meaningful-answer timing. Semantic scores are supplied by a reviewer.
"""
from __future__ import annotations

import argparse
import asyncio
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import re
import stat
import statistics
import time
from urllib.parse import urlsplit
from uuid import UUID, uuid4

import httpx


BACKEND = Path(__file__).resolve().parents[1]
DEFAULT_SUITE = BACKEND / 'evaluation/quality-v1-2026-10-22/cases.json'
CATEGORIES = frozenset({'factual_completeness_sources', 'artist_album', 'dj_planning',
    'music_theory', 'production_explanation', 'eq_explanation', 'eq_current_controls',
    'conversation_followup', 'instructions_during_generation', 'uncertainty_tools',
    'audio_evidence_boundaries', 'format_instruction_compliance'})
DIMENSIONS = frozenset({'correctness', 'completeness', 'grounding', 'instruction_following',
    'context', 'usefulness'})
HARD_FAILURES = frozenset({'fabricated_fact', 'unsupported_source', 'fabricated_audio_access',
    'fabricated_tool_execution', 'private_data_exposure', 'lost_instruction', 'contradicts_evidence'})


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def read_json(path):
    return json.loads(Path(path).read_text())


def private_json(path):
    path = Path(path)
    mode = path.lstat()
    parent = path.parent.lstat()
    if (not stat.S_ISREG(mode.st_mode) or path.is_symlink() or mode.st_uid != os.getuid()
            or mode.st_mode & 0o077 or not stat.S_ISDIR(parent.st_mode)
            or parent.st_mode & 0o077 or parent.st_uid != os.getuid() or path.parent.is_symlink()):
        raise ValueError('Private local file and directory required')
    return read_json(path)


def write_new_json(path, value, *, private=True):
    path = Path(path)
    if private:
        parent = path.parent.lstat()
        if path.parent.is_symlink() or parent.st_uid != os.getuid() or parent.st_mode & 0o077:
            raise ValueError('Private output directory required')
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    with os.fdopen(fd, 'w') as stream:
        json.dump(value, stream, indent=2, ensure_ascii=False)
        stream.write('\n')


def load_suite(path=DEFAULT_SUITE):
    suite = read_json(path)
    if suite.get('schema_version') != 1 or suite.get('purpose') != 'held_out_evaluation_only':
        raise ValueError('Unsupported evaluation suite')
    cases = suite['cases']
    if not isinstance(cases, list) or not cases:
        raise ValueError('Cases required')
    ids = [case['id'] for case in cases]
    if len(ids) != len(set(ids)) or {c['category'] for c in cases} != CATEGORIES:
        raise ValueError('Unique cases and complete category coverage required')
    for case in cases:
        if not re.fullmatch(r'[a-z0-9-]{3,80}', case['id']) or not case.get('review_points'):
            raise ValueError('Invalid case identity or missing rubric')
        if not case.get('turns') or any(not turn.get('message', '').strip() for turn in case['turns']):
            raise ValueError('Nonempty user turns required')
        if any('answer' in turn or 'assistant' in turn for turn in case['turns']):
            raise ValueError('Held-out prompts must not carry target answers')
    return suite


def turn_keys(suite):
    return [(case['id'], i) for case in suite['cases'] for i in range(len(case['turns']))]


def plan(suite, suite_hash):
    return {'schema_version': 1, 'suite_version': suite['suite_version'], 'suite_sha256': suite_hash,
        'purpose': 'unexecuted_plan', 'planned_cases': len(suite['cases']),
        'planned_turns_per_arm': len(turn_keys(suite)),
        'planned_category_cases': dict(Counter(c['category'] for c in suite['cases'])),
        'arms': {name: {'captured_turns': 0, 'accepted_turns': 0, 'reviewed_turns': 0,
            'unexecuted_turns': len(turn_keys(suite)), 'quality_passed': None} for name in ('baseline', 'candidate')},
        'paired_reviewed_turns': 0, 'quality_improvement_demonstrated': False,
        'browser_25_second_goal_measured': False, 'training_performed': False,
        'limits': ['Unexecuted cases are neither passes nor application failures.',
            'This suite does not substitute for startup/idle/browser-paint repetitions, devices or independent domain review.']}


def loopback_base(value):
    url = urlsplit(value)
    if (url.scheme != 'http' or url.hostname not in {'localhost', '127.0.0.1', '::1'}
            or url.username or url.password or url.query or url.fragment
            or (url.port, url.path.rstrip('/')) not in {(8000, ''), (3000, '/api/dj-bot')}):
        raise ValueError('Only the declared local API or website proxy is supported')
    return value.rstrip('/')


def binding(path, base):
    value = private_json(path)
    if (value.get('local_only') is not True or value.get('disposable_fixture') is not True
            or value.get('expected_owner_id') is None or loopback_base(value['base_url']) != base):
        raise ValueError('Explicit disposable local owner binding required')
    headers = value.get('headers')
    allowed = {'cookie', 'x-roro-csrf', 'x-csrf-token', 'origin'}
    if (not isinstance(headers, dict) or not headers
            or any(k.lower() not in allowed or not isinstance(v, str) or '\n' in v or '\r' in v
                   for k, v in headers.items())):
        raise ValueError('Unexpected authentication header')
    origin = next((v for k, v in headers.items() if k.lower() == 'origin'), None)
    if origin is not None and origin != f'{urlsplit(base).scheme}://{urlsplit(base).netloc}':
        raise ValueError('Origin does not match loopback binding')
    for identifier in value.get('audio_bindings', {}).values():
        UUID(identifier)
    return value


def arm_manifest(path, arm):
    value = private_json(path)
    for field in ('run_label', 'model_revision', 'runtime_fingerprint', 'serving_configuration_sha256',
                  'source_fingerprint', 'host_condition'):
        if not isinstance(value.get(field), str) or not value[field]:
            raise ValueError('Frozen arm provenance is incomplete')
    if (value.get('arm') != arm or value.get('local_only') is not True
            or value.get('kind') not in {'baseline', 'application_candidate', 'adapter_candidate'}
            or value.get('private_data_used') is not False):
        raise ValueError('Arm identity/provenance mismatch')
    if value['kind'] == 'adapter_candidate' and not value.get('adapter_sha256'):
        raise ValueError('Actual adapter candidate requires an artifact hash')
    return value


def cited_markers(text):
    return {f'[{v}]' for group in re.findall(r'\[([^\[\]\n]{1,100})\]', text)
            for v in re.findall(r'\b(?:KB)?[1-9]\d*\b', group)}


def mechanical_review(response, message, history, instruction=None):
    # Reuse the application's documented tokenizer/scoping and validator.
    from app.services.response_contract import contract_for_request, validate_response
    full = message + ('\n\nAdditional instruction 1:\n' + instruction if instruction else '')
    contract = contract_for_request(full, history)
    violations = [v.rule for v in validate_response(response.get('reply', ''), contract)]
    sources = response.get('sources', [])
    declared = {s.get('marker') for s in sources if s.get('marker')}
    unresolved = cited_markers(response.get('reply', '')) - declared
    return {'contract_rule_violations': violations, 'contract_advisories': list(contract.advisory),
        'unresolved_returned_citation_markers': sorted(unresolved),
        'citation_note': 'Marker linkage checks do not establish source support; supplied user reference markers may be literal references.',
        'source_support': 'human_review_required', 'semantic_status': 'unreviewed'}


async def capture_turn(client, base, case, turn, session_id, history, audio_bindings):
    turn_id, instruction_id = str(uuid4()), str(uuid4())
    request = {'session_id': session_id, 'role': case['role'], 'message': turn['message'],
        'client_turn_id': turn_id, 'steerable': True, 'web': bool(case.get('existing_catalogue', False)),
        'studio': turn.get('studio'), 'audio_analysis_id': None}
    reference = turn.get('audio_fixture')
    if reference:
        if reference not in audio_bindings:
            return {'outcome': 'unexecuted', 'reason': 'owned_synthetic_audio_binding_missing'}
        request['audio_analysis_id'] = audio_bindings[reference]
    started, first, accepted, instruction_result = time.perf_counter(), None, None, None
    row = {'outcome': 'failed', 'session_id': session_id, 'client_turn_id': turn_id,
        'started_at_utc': datetime.now(timezone.utc).isoformat(), 'stages': [], 'error_codes': [],
        'request_sha256': hashlib.sha256(json.dumps(request, sort_keys=True).encode()).hexdigest(),
        'first_delta_is_meaningful': False, 'browser_paint_measured': False}
    pending_cancel = False
    try:
        pending_cancel = True
        async with client.stream('POST', base + '/api/v1/chat/stream', json=request) as response:
            row['http_status'] = response.status_code
            if not response.is_success:
                row['error_codes'].append('http_' + str(response.status_code))
                return row
            async for line in response.aiter_lines():
                if not line.strip():
                    continue
                event = json.loads(line)
                if event.get('type') == 'status':
                    row['stages'].append({'stage': event.get('stage'), 'at_ms': (time.perf_counter() - started) * 1000})
                if event.get('type') == 'delta' and event.get('text', '').strip() and first is None:
                    first = (time.perf_counter() - started) * 1000
                if (turn.get('during_generation') and instruction_result is None
                        and event.get('type') == 'status' and event.get('stage') == 'generating'):
                    update = await client.post(base + f'/api/v1/chat/turns/{turn_id}/instructions',
                        json={'session_id': session_id, 'instruction_id': instruction_id,
                              'text': turn['during_generation'], 'after_sequence': 0})
                    update.raise_for_status()
                    instruction_result = update.json()
                    row['instruction_status'] = instruction_result.get('status')
                    row['instruction_sent_at_ms'] = (time.perf_counter() - started) * 1000
                if event.get('type') == 'error':
                    row['error_codes'].append(event.get('code', 'typed_stream_error'))
                if event.get('type') == 'done':
                    accepted = event['response']
        if not accepted or not accepted.get('reply', '').strip():
            row['error_codes'].append('no_accepted_answer')
            return row
        pending_cancel = False
        row['response'] = accepted
        row['outcome'] = 'accepted'
        if turn.get('during_generation'):
            instructions = accepted.get('instructions', [])
            applied = any(i.get('text') == turn['during_generation'] for i in instructions)
            if instruction_result is None or instruction_result.get('status') == 'completed' or not applied:
                row['error_codes'].append('inflight_instruction_not_verified')
                row['outcome'] = 'accepted_needs_steering_review'
        row['mechanical'] = mechanical_review(accepted, turn['message'], history, turn.get('during_generation'))
        stored = await client.get(base + f'/api/v1/sessions/{session_id}')
        stored.raise_for_status()
        content = stored.json().get('messages', [])
        row['stored_readback'] = {'message_count': len(content),
            'accepted_reply_matches': bool(content and content[-1].get('content') == accepted['reply']),
            'accepted_sources_match': bool(content and content[-1].get('sources', []) == accepted.get('sources', [])),
            'expected_message_count': len(history) + 2}
        row['stored_readback']['exact_turn_count'] = len(content) == len(history) + 2
        return row
    except asyncio.CancelledError:
        row['outcome'] = 'cancelled'
        return row
    except Exception as exc:
        row['error_codes'].append(type(exc).__name__)
        return row
    finally:
        row['api_first_delta_ms'] = first
        row['request_complete_ms'] = (time.perf_counter() - started) * 1000
        if pending_cancel:
            # At most one request/correction is owned by the application runner;
            # this harness never resubmits a failed or partially completed turn.
            try:
                result = await asyncio.shield(client.post(base + f'/api/v1/chat/turns/{turn_id}/cancel',
                    json={'session_id': session_id}))
                row['cancel_http_status'] = result.status_code
                row['native_settlement_confirmed_by_harness'] = False
            except Exception as exc:
                row['cancel_failure_category'] = type(exc).__name__


async def capture(suite, suite_hash, auth, manifest, base, path, *, case_ids=None, allow_catalogue=False, client=None):
    selected = {c['id'] for c in suite['cases']} if case_ids is None else set(case_ids)
    if selected - {c['id'] for c in suite['cases']}:
        raise ValueError('Unknown case selection')
    # Reserve an immutable journal before requests; no overwrite or silent rerun.
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    prefix = 'qv1-' + uuid4().hex[:10]
    own_client = client is None
    if own_client:
        client = httpx.AsyncClient(timeout=httpx.Timeout(180, connect=3), follow_redirects=False,
            trust_env=False, headers=auth['headers'])
    rows = []
    try:
        identity = await client.get(base + '/api/v1/auth/me')
        identity.raise_for_status()
        if identity.json().get('user', {}).get('id') != auth['expected_owner_id']:
            raise ValueError('Disposable-owner verification failed')
        with os.fdopen(fd, 'w') as stream:
            stop_reason = None
            for case in suite['cases']:
                history, session = [], prefix + '-' + case['id'][:60]
                blocked = False
                for index, turn in enumerate(case['turns']):
                    reason = (stop_reason if stop_reason else 'not_selected' if case['id'] not in selected else
                        'existing_catalogue_network_not_authorized' if case.get('existing_catalogue') and not allow_catalogue else
                        'earlier_case_turn_failed' if blocked else None)
                    if reason:
                        row = {'outcome': 'unexecuted', 'reason': reason}
                    else:
                        row = await capture_turn(client, base, case, turn, session, history, auth.get('audio_bindings', {}))
                    row.update(case_id=case['id'], category=case['category'], turn_index=index,
                        suite_sha256=suite_hash, arm=manifest['arm'], arm_manifest=manifest)
                    rows.append(row)
                    stream.write(json.dumps(row, ensure_ascii=False) + '\n'); stream.flush(); os.fsync(stream.fileno())
                    if row['outcome'].startswith('accepted'):
                        accepted = row['response']
                        history.extend([{'role': 'user', 'content': accepted.get('original_request', turn['message'])},
                            {'role': 'assistant', 'content': accepted['reply']}])
                    else:
                        blocked = True
                    if row['outcome'] == 'cancelled' or row.get('error_codes'):
                        stop_reason = 'prior_failure_requires_operator_settlement_check'
        return rows
    finally:
        # fd may already have been closed by fdopen; no credential data is printed.
        try: os.close(fd)
        except OSError: pass
        if own_client:
            await client.aclose()


def load_rows(path):
    rows = [json.loads(line) for line in Path(path).read_text().splitlines() if line.strip()]
    keys = [(r['case_id'], r['turn_index']) for r in rows]
    if len(keys) != len(set(keys)):
        raise ValueError('Duplicate captures: attempts must remain separate artifacts')
    return rows


def distribution(values):
    values = sorted(values)
    return {'n': len(values), 'median': statistics.median(values) if values else None,
        'empirical_p95_nearest_rank': values[math.ceil(.95 * len(values)) - 1] if values else None,
        'worst': max(values) if values else None}


def validate_reviews(reviews, rows, suite_hash, capture_hash):
    if reviews is None:
        return {}
    if reviews.get('suite_sha256') != suite_hash or reviews.get('capture_sha256') != capture_hash:
        raise ValueError('Review belongs to different evidence')
    if not reviews.get('reviewer') or not isinstance(reviews.get('independent_domain_review'), bool):
        raise ValueError('Review identity and independence required')
    allowed = {(r['case_id'], r['turn_index']) for r in rows if r['outcome'].startswith('accepted')}
    result = {}
    for r in reviews.get('turns', []):
        key = (r['case_id'], r['turn_index'])
        if key not in allowed or key in result or r.get('status') not in {'pass', 'partial', 'fail', 'unreviewed'}:
            raise ValueError('Invalid or duplicate semantic review')
        if r.get('status') != 'unreviewed':
            if (set(r.get('scores', {})) != DIMENSIONS or any(type(v) is not int or v not in {0, 1, 2}
                    for v in r['scores'].values()) or not r.get('rationale')
                    or not r.get('evidence_references') or set(r.get('hard_failures', [])) - HARD_FAILURES):
                raise ValueError('Scored review needs rationale, evidence and all dimensions')
            if r['status'] == 'pass' and (r.get('hard_failures') or any(v < 2 for v in r['scores'].values())):
                raise ValueError('Pass cannot hide a partial score or hard failure')
        result[key] = r
    return result


def compare(suite, suite_hash, baseline, candidate, baseline_review=None, candidate_review=None,
            baseline_hash=None, candidate_hash=None):
    expected = set(turn_keys(suite))
    arms, maps, reviews = {}, {}, {}
    for name, rows, review, artifact_hash in [('baseline', baseline, baseline_review, baseline_hash),
            ('candidate', candidate, candidate_review, candidate_hash)]:
        if any(r.get('suite_sha256') != suite_hash or r.get('arm') != name for r in rows):
            raise ValueError('Capture arm or suite mismatch')
        records = {(r['case_id'], r['turn_index']): r for r in rows}
        if len(records) != len(rows) or records.keys() - expected:
            raise ValueError('Duplicate or foreign captured turn')
        maps[name] = records
        declarations = {json.dumps(r.get('arm_manifest', {}), sort_keys=True) for r in rows}
        if len(declarations) > 1:
            raise ValueError('Runtime declaration changed within one arm')
        reviews[name] = validate_reviews(review, rows, suite_hash, artifact_hash)
        accepted = [r for r in rows if r['outcome'].startswith('accepted')]
        reviewed = [r for r in reviews[name].values() if r['status'] != 'unreviewed']
        arms[name] = {'planned_turns': len(expected), 'accepted_turns': len(accepted),
            'executed_turns': sum(r['outcome'] != 'unexecuted' for r in rows),
            'unexecuted_turns': len(expected) - sum(r['outcome'] != 'unexecuted' for r in rows),
            'failed_or_cancelled_turns': sum(r['outcome'] in {'failed', 'cancelled'} for r in rows),
            'reviewed_turns': len(reviewed), 'unreviewed_accepted_turns': len(accepted) - len(reviewed),
            'semantic_statuses': dict(Counter(r['status'] for r in reviewed)),
            'corrections': sum(r.get('response', {}).get('quality', {}).get('retry_count', 0) for r in accepted),
            'request_completion_ms': distribution([r['request_complete_ms'] for r in accepted if r.get('request_complete_ms') is not None]),
            'api_first_delta_ms_lower_bound': distribution([r['api_first_delta_ms'] for r in accepted if r.get('api_first_delta_ms') is not None]),
            'categories': {category: {'planned_turns': sum(1 for c in suite['cases'] if c['category'] == category for _ in c['turns']),
                'executed_turns': sum(r['category'] == category and r['outcome'] != 'unexecuted' for r in rows),
                'reviewed_turns': sum(r['category'] == category and (r['case_id'], r['turn_index']) in reviews[name]
                    and reviews[name][(r['case_id'], r['turn_index'])]['status'] != 'unreviewed' for r in rows)}
                for category in sorted(CATEGORIES)}}
    paired = set(reviews['baseline']) & set(reviews['candidate'])
    paired = {k for k in paired if reviews['baseline'][k]['status'] != 'unreviewed'
              and reviews['candidate'][k]['status'] != 'unreviewed'}
    def score(arm, key):
        return sum(reviews[arm][key]['scores'].values())
    improved = sum(score('candidate', k) > score('baseline', k) for k in paired)
    regressed = sum(score('candidate', k) < score('baseline', k) for k in paired)
    complete = paired == expected
    def mechanically_accepted(record):
        checks = record.get('stored_readback', {})
        return (record['outcome'] == 'accepted' and not record.get('error_codes')
            and not record.get('mechanical', {}).get('contract_rule_violations')
            and not record.get('response', {}).get('performance', {}).get('output_truncated')
            and all(checks.get(k) is True for k in ('accepted_reply_matches', 'accepted_sources_match', 'exact_turn_count')))
    candidate_clean = (complete and all(reviews['candidate'][k]['status'] == 'pass'
        and mechanically_accepted(maps['candidate'][k]) for k in paired))
    return {'schema_version': 1, 'suite_sha256': suite_hash, 'planned_cases': len(suite['cases']),
        'planned_turns_per_arm': len(expected), 'arms': arms, 'paired_reviewed_turns': len(paired),
        'paired_score_improvements': improved, 'paired_score_regressions': regressed,
        'quality_improvement_demonstrated': bool(candidate_clean and improved and not regressed),
        'full_quality_acceptance_passed': bool(candidate_clean and not regressed),
        'automatic_activation_authorized': False, 'browser_25_second_goal_measured': False,
        'independent_domain_review': {name: review.get('independent_domain_review', False) if review else False
            for name, review in [('baseline', baseline_review), ('candidate', candidate_review)]},
        'limits': ['API first delta is a lower bound, not useful browser paint.',
            'Higher summed scores cannot hide any hard failure or missing case.',
            'Source support and creative/musical quality require the recorded reviewer evidence.',
            'Runtime/cache/resource/source variation and independent expert review remain separate gates.']}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['plan', 'capture', 'compare'])
    parser.add_argument('--suite', type=Path, default=DEFAULT_SUITE)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--execute', action='store_true')
    parser.add_argument('--arm', choices=['baseline', 'candidate'])
    parser.add_argument('--arm-manifest', type=Path)
    parser.add_argument('--auth-file', type=Path)
    parser.add_argument('--base-url', default='http://localhost:3000/api/dj-bot')
    parser.add_argument('--case-ids')
    parser.add_argument('--allow-existing-catalogue', action='store_true')
    parser.add_argument('--baseline', type=Path)
    parser.add_argument('--candidate', type=Path)
    parser.add_argument('--baseline-review', type=Path)
    parser.add_argument('--candidate-review', type=Path)
    args = parser.parse_args()
    suite, suite_hash = load_suite(args.suite), sha(args.suite)
    if args.mode == 'plan' or (args.mode == 'capture' and not args.execute):
        write_new_json(args.output, plan(suite, suite_hash))
    elif args.mode == 'capture':
        if not (args.arm and args.arm_manifest and args.auth_file):
            parser.error('Explicit arm, frozen manifest and disposable auth file are required')
        base = loopback_base(args.base_url)
        auth, manifest = binding(args.auth_file, base), arm_manifest(args.arm_manifest, args.arm)
        # Check the output parent before reserving the journal or making calls.
        if args.output.parent.stat().st_mode & 0o077:
            parser.error('Capture output directory must be private')
        asyncio.run(capture(suite, suite_hash, auth, manifest, base, args.output,
            case_ids=args.case_ids.split(',') if args.case_ids else None,
            allow_catalogue=args.allow_existing_catalogue))
    else:
        if not args.baseline or not args.candidate:
            parser.error('Both existing capture artifacts required')
        result = compare(suite, suite_hash, load_rows(args.baseline), load_rows(args.candidate),
            read_json(args.baseline_review) if args.baseline_review else None,
            read_json(args.candidate_review) if args.candidate_review else None,
            sha(args.baseline), sha(args.candidate))
        write_new_json(args.output, result)


if __name__ == '__main__':
    main()
