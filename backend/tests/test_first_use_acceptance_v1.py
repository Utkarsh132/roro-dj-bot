"""Offline scenario/timing acceptance; no browser automation or service calls."""
import copy

import pytest

from scripts import summarize_first_use_v1 as latency


def observation(planned, *, whole=20000, first=12000):
    scenario = planned['scenario']
    identity = planned['trial_id']
    proof = {'runtime_fingerprint': 'synthetic-runtime', 'model_revision': 'synthetic-pinned-model',
        'serving_configuration_sha256': 'a'*64, 'readiness_wait_triggered': False,
        'first_chat_request_in_instance': True, 'startup_duration_ms': 1000,
        'native_epoch_before': 'before-'+identity, 'native_epoch_after': 'after-'+identity,
        'api_instance_before': 'before-'+identity, 'api_instance_after': 'after-'+identity,
        'navigation_type': 'open' if scenario == 'website_open' else 'reload',
        'page_instance': identity, 'first_chat_request_on_page': True,
        'idle_seconds_observed': 120, 'no_model_requests_during_idle': True,
        'warm_reference_condition_recorded': True}
    return {**planned, 'outcome': 'accepted', 'scenario_proof': proof,
        'trace': {'outcome': 'accepted', 'input_clock': 'event-monotonic', 'input_source': 'send-click',
            'first_accepted_answer_text_visible_ms': first, 'accepted_reply_visible_ms': whole},
        'semantic_review': {'status': 'pass', 'reviewer': 'offline-test', 'evidence_reference': 'synthetic-snapshot'}}


def test_required_workload_is_35_trials_and_25_seconds_not_historical_20():
    plan = latency.plan()
    assert plan['target_ms'] == 25000 and plan['minimum_idle_seconds'] == 120
    assert len(plan['trials']) == 35 and plan['planned_first_use_trials'] == 25
    assert plan['scenario_counts'] == {'model_startup':5,'api_startup':5,'website_open':5,'website_reload':5,'idle':5,'warm':10}
    assert {v['question_family']for v in plan['trials']} == {'factual','creative','contextual','tool_related'}


def test_unexecuted_trials_are_retained_in_every_scenario():
    report = latency.summarize(latency.plan(), [])
    assert report['planned_trials'] == 35 and report['observed_trials'] == 0
    assert report['status_counts'] == {'unexecuted':35}
    assert not report['latency_acceptance_met']
    assert report['warm_no_material_regression'] is None


def test_all_trials_need_actual_evidence_and_warm_comparison_before_acceptance():
    plan = latency.plan();rows=[observation(v)for v in plan['trials']]
    report=latency.summarize(plan,rows)
    assert report['all_required_observations_verified'] and report['all_first_use_trials_within_25_seconds']
    assert not report['latency_acceptance_met']
    report=latency.summarize(plan,rows,[20000]*10)
    assert report['latency_acceptance_met'] and report['warm_no_material_regression']
    assert not report['universal_latency_maximum_claimed'] and not report['automatic_activation_authorized']


def test_arbitrary_partial_text_does_not_turn_slow_whole_answer_into_pass():
    trial=observation(latency.plan()['trials'][0],first=10000,whole=40000)
    result=latency.evaluate_trial(trial,25000,120)
    assert result['status']=='inconclusive_useful_partial_time'
    assert result['useful_visible_ms']==40000
    trial['trace']['first_accepted_answer_text_visible_ms']=30000
    assert latency.evaluate_trial(trial,25000,120)['status']=='definite_miss'


def test_complete_meaningful_partial_requires_timestamped_snapshot_and_review():
    trial=observation(latency.plan()['trials'][0],whole=40000)
    trial['visible_meaningful_unit']={'at_ms':24000,'reviewed_meaningful':True,
        'complete_visible_text_sha256':'b'*64,'evidence_reference':'unit-snapshot'}
    assert latency.evaluate_trial(trial,25000,120)['status']=='within_target'
    del trial['visible_meaningful_unit']['complete_visible_text_sha256']
    assert latency.evaluate_trial(trial,25000,120)['status']=='unverified'


@pytest.mark.parametrize('damage', ['unreviewed','handler_clock','startup_epoch','readiness_wait','idle_interval'])
def test_missing_proof_never_becomes_latency_pass(damage):
    planned=next(v for v in latency.plan()['trials']if v['scenario']==('idle'if damage=='idle_interval'else'model_startup'))
    trial=observation(planned)
    if damage=='unreviewed':trial['semantic_review']['status']='unreviewed'
    elif damage=='handler_clock':trial['trace']['input_clock']='handler-entry'
    elif damage=='startup_epoch':trial['scenario_proof']['native_epoch_after']=trial['scenario_proof']['native_epoch_before']
    elif damage=='readiness_wait':trial['scenario_proof']['readiness_wait_triggered']=True
    else:trial['scenario_proof']['idle_seconds_observed']=119
    assert latency.evaluate_trial(trial,25000,120)['status']=='unverified'


def test_reusing_a_model_epoch_is_not_five_independent_cold_trials():
    plan=latency.plan();rows=[observation(v)for v in plan['trials']]
    rows[1]['scenario_proof']['native_epoch_after']=rows[0]['scenario_proof']['native_epoch_after']
    result=latency.summarize(plan,rows,[20000]*10)
    assert result['independence_problems']==['model_startup_reused_instance']
    assert not result['all_required_observations_verified'] and not result['latency_acceptance_met']


def test_failures_cancellations_and_missing_trials_remain_counted():
    plan=latency.plan();rows=[observation(v)for v in plan['trials'][:3]]
    rows[0]['outcome']='failed';rows[1]['outcome']='cancelled'
    result=latency.summarize(plan,rows)
    assert result['status_counts']=={'application_failure_or_cancellation':2,'within_target':1,'unexecuted':32}
    assert not result['latency_acceptance_met']


def test_material_warm_regression_prevents_acceptance_even_if_first_use_passes():
    plan=latency.plan();rows=[observation(v,whole=23000,first=10000)for v in plan['trials']]
    result=latency.summarize(plan,rows,[20000]*10)
    assert result['all_first_use_trials_within_25_seconds']
    assert result['warm_no_material_regression'] is False and not result['latency_acceptance_met']


def test_duplicate_foreign_trials_and_short_baseline_are_rejected():
    plan=latency.plan();row=observation(plan['trials'][0])
    with pytest.raises(ValueError):latency.summarize(plan,[row,row])
    with pytest.raises(ValueError):latency.summarize(plan,[{**row,'trial_id':'foreign'}])
    with pytest.raises(ValueError):latency.summarize(plan,[],[1000]*9)
