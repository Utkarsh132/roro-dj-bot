"""Offline acceptance of actual UI traces; never controls UI, services or models."""
from __future__ import annotations

import argparse
from collections import Counter
import json
import math
from pathlib import Path
import re
import statistics


SCENARIOS = ('model_startup', 'api_startup', 'website_open', 'website_reload', 'idle', 'warm')


def plan():
    families = ('factual', 'creative', 'contextual', 'tool_related')
    trials = [{'trial_id': f'{scenario}-{index + 1}', 'scenario': scenario,
        'question_family': families[index % len(families)]}
        for scenario in SCENARIOS for index in range(10 if scenario == 'warm' else 5)]
    return {'schema_version': 1, 'plan_version': 'first-use-25s-v1-2026-10-22',
        'target_ms': 25000, 'minimum_idle_seconds': 120,
        'planned_trials': 35, 'planned_first_use_trials': 25, 'planned_warm_trials': 10,
        'scenario_counts': dict(Counter(t['scenario'] for t in trials)), 'trials': trials,
        'warm_regression_policy': {'relative_increase': .10, 'absolute_increase_ms': 500,
            'rule': 'A regression is material when both limits are exceeded, for either median or empirical p95. Declare this comparison policy before running.'},
        'execute_controls': 'None: only the coordinating operator uses the actual browser and exact recoverable service launch.',
        'startup_policy': 'Five fresh native model epochs and five fresh API instances. Record startup duration separately. If Send triggers or waits for readiness, that wait stays in the actual input-to-visible trace.',
        'coverage_policy': 'At least five independent first-use trials per applicable scenario and ten warm references; no repeat-until-fast or cache-hit requirement.',
        'status': 'unexecuted', 'goal_complete': False}


def distribution(values):
    values = sorted(values)
    return {'n': len(values), 'median_ms': statistics.median(values) if values else None,
        'empirical_p95_nearest_rank_ms': values[math.ceil(.95 * len(values)) - 1] if values else None,
        'worst_ms': max(values) if values else None}


def finite_nonnegative(value):
    return type(value) in (float, int) and math.isfinite(value) and value >= 0


def proof_problems(trial, minimum_idle):
    scenario, evidence = trial['scenario'], trial.get('scenario_proof', {})
    problems = []
    if not evidence.get('runtime_fingerprint') or not evidence.get('model_revision') or not evidence.get('serving_configuration_sha256'):
        problems.append('runtime_provenance_missing')
    if evidence.get('readiness_wait_triggered') is not False and evidence.get('readiness_wait_included_in_trace') is not True:
        problems.append('readiness_wait_inclusion_unverified')
    if scenario in {'model_startup', 'api_startup'}:
        prefix = 'native_epoch' if scenario == 'model_startup' else 'api_instance'
        if (not evidence.get(prefix + '_after') or evidence.get(prefix + '_before') == evidence.get(prefix + '_after')
                or evidence.get('first_chat_request_in_instance') is not True
                or not finite_nonnegative(evidence.get('startup_duration_ms'))):
            problems.append('fresh_startup_first_request_unverified')
    elif scenario in {'website_open', 'website_reload'}:
        if (evidence.get('navigation_type') != ('open' if scenario == 'website_open' else 'reload')
                or not evidence.get('page_instance') or evidence.get('first_chat_request_on_page') is not True):
            problems.append('fresh_page_first_request_unverified')
    elif scenario == 'idle':
        if (not finite_nonnegative(evidence.get('idle_seconds_observed'))
                or evidence['idle_seconds_observed'] < minimum_idle
                or evidence.get('no_model_requests_during_idle') is not True):
            problems.append('declared_idle_interval_unverified')
    elif scenario == 'warm' and evidence.get('warm_reference_condition_recorded') is not True:
        problems.append('warm_condition_missing')
    return problems


def evaluate_trial(trial, target, minimum_idle):
    outcome = trial.get('outcome', 'unexecuted')
    result = {'trial_id': trial['trial_id'], 'scenario': trial['scenario'], 'outcome': outcome,
              'status': 'unexecuted', 'useful_visible_ms': None, 'problems': []}
    if outcome == 'unexecuted':
        return result
    if outcome != 'accepted':
        result['status'] = 'application_failure_or_cancellation'
        return result
    trace = trial.get('trace', {})
    whole, first = trace.get('accepted_reply_visible_ms'), trace.get('first_accepted_answer_text_visible_ms')
    if (trace.get('outcome') != 'accepted' or trace.get('input_clock') not in {'event-monotonic', 'event-epoch'}
            or trace.get('input_source') not in {'enter-key', 'send-click', 'suggestion-click'}
            or not finite_nonnegative(whole) or not finite_nonnegative(first) or first > whole):
        result['problems'].append('actual_input_accepted_visibility_trace_missing')
    result['problems'].extend(proof_problems(trial, minimum_idle))
    semantic = trial.get('semantic_review', {})
    if semantic.get('status') != 'pass' or not semantic.get('reviewer') or not semantic.get('evidence_reference'):
        result['problems'].append('usefulness_or_answer_quality_not_verified')
    if result['problems']:
        result['status'] = 'unverified'
        return result
    # Whole accepted answer is a conservative upper bound. Arbitrary partial
    # tokens cannot be retrospectively relabelled a complete meaningful unit.
    useful, basis = whole, 'whole_accepted_answer_upper_bound'
    unit = trial.get('visible_meaningful_unit')
    if unit:
        if (unit.get('reviewed_meaningful') is not True or not finite_nonnegative(unit.get('at_ms'))
                or not first <= unit['at_ms'] <= whole
                or not re.fullmatch('[a-f0-9]{64}', unit.get('complete_visible_text_sha256', ''))
                or not unit.get('evidence_reference')):
            result['status'] = 'unverified'
            result['problems'].append('meaningful_partial_unit_not_timestamped_and_reviewed')
            return result
        useful, basis = unit['at_ms'], 'timestamped_reviewed_visible_unit'
    result.update(useful_visible_ms=useful, timing_basis=basis,
        first_surviving_text_ms=first, whole_accepted_visible_ms=whole)
    if trial['scenario'] == 'warm':
        result['status'] = 'verified_warm_reference'
    elif useful <= target:
        result['status'] = 'within_target'
    elif basis == 'timestamped_reviewed_visible_unit' or first > target:
        result['status'] = 'definite_miss'
    else:
        result['status'] = 'inconclusive_useful_partial_time'
    return result


def summarize(declaration, observed, baseline_warm=None):
    expected = {t['trial_id']: t for t in declaration['trials']}
    actual = {}
    for trial in observed:
        key = trial['trial_id']
        if key not in expected or key in actual or trial['scenario'] != expected[key]['scenario']:
            raise ValueError('Foreign, duplicate or mismatched trial')
        actual[key] = trial
    results = [evaluate_trial(actual.get(key, {**value, 'outcome': 'unexecuted'}),
        declaration['target_ms'], declaration['minimum_idle_seconds']) for key, value in expected.items()]
    independence = []
    for scenario, field in [('model_startup', 'native_epoch_after'), ('api_startup', 'api_instance_after'),
            ('website_open', 'page_instance'), ('website_reload', 'page_instance')]:
        values = [t.get('scenario_proof', {}).get(field) for t in observed
            if t['scenario'] == scenario and t.get('outcome') == 'accepted']
        values = [v for v in values if v]
        if len(values) != len(set(values)):
            independence.append(scenario + '_reused_instance')
    first_use = [r for r in results if r['scenario'] != 'warm']
    warm = [r['useful_visible_ms'] for r in results if r['status'] == 'verified_warm_reference']
    complete = all(r['status'] in {'within_target', 'definite_miss', 'inconclusive_useful_partial_time',
        'verified_warm_reference'} for r in results) and not independence
    within = all(r['status'] == 'within_target' for r in first_use) and not independence
    no_warm_regression = None
    baseline_stats = None
    if baseline_warm is not None:
        if len(baseline_warm) < 10 or any(not finite_nonnegative(v) for v in baseline_warm):
            raise ValueError('Ten valid predeclared baseline warm samples required')
        baseline_stats = distribution(baseline_warm)
        if len(warm) == declaration['planned_warm_trials']:
            current = distribution(warm)
            policy = declaration['warm_regression_policy']
            no_warm_regression = not any(current[key] - baseline_stats[key] > policy['absolute_increase_ms']
                and current[key] > baseline_stats[key] * (1 + policy['relative_increase'])
                for key in ('median_ms', 'empirical_p95_nearest_rank_ms'))
    return {'schema_version': 1, 'plan_version': declaration['plan_version'], 'target_ms': declaration['target_ms'],
        'planned_trials': len(expected), 'observed_trials': len(observed),
        'status_counts': dict(Counter(r['status'] for r in results)), 'trials': results,
        'scenario_results': {scenario: {'planned': sum(t['scenario'] == scenario for t in expected.values()),
            'status_counts': dict(Counter(r['status'] for r in results if r['scenario'] == scenario)),
            'verified_useful_visible_ms': distribution([r['useful_visible_ms'] for r in results
                if r['scenario'] == scenario and r['useful_visible_ms'] is not None])} for scenario in SCENARIOS},
        'independence_problems': independence, 'all_required_observations_verified': complete,
        'all_first_use_trials_within_25_seconds': within,
        'warm_reference_ms': distribution(warm), 'baseline_warm_reference_ms': baseline_stats,
        'warm_no_material_regression': no_warm_regression,
        'latency_acceptance_met': bool(complete and within and no_warm_regression is True),
        'universal_latency_maximum_claimed': False, 'automatic_activation_authorized': False,
        'limits': ['Only the declared local workload is assessed.',
            'First arbitrary streamed text is not proof of a useful visible unit.',
            'Startup/readiness proof and independent instance declarations require operator evidence.',
            'This offline program does not create or verify browser traces, restart services or make a model request.']}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--observations', type=Path)
    parser.add_argument('--baseline-warm', type=Path)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    observations = json.loads(args.observations.read_text()) if args.observations else []
    baseline = json.loads(args.baseline_warm.read_text()) if args.baseline_warm else None
    result = summarize(plan(), observations, baseline)
    descriptor = __import__('os').open(args.output, __import__('os').O_WRONLY | __import__('os').O_CREAT | __import__('os').O_EXCL, 0o600)
    with __import__('os').fdopen(descriptor, 'w') as stream:
        json.dump(result, stream, indent=2)
        stream.write('\n')


if __name__ == '__main__':
    main()
