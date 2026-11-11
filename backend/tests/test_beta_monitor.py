from app.services.beta_monitor import assess, summarize_events
import pytest


@pytest.mark.parametrize('metric,category', [
    ({'website_ready': False}, 'website_dependency_unavailable'),
    ({'provider_reachable': False}, 'inference_unavailable'),
    ({'events': {'auth_checks': 20, 'auth_unavailable': 1}}, 'authentication_verification_unavailable'),
    ({'events': {'completion_p95_ms': 80_000}}, 'inference_latency'),
    ({'queue': {'oldest_runnable_seconds': 300}}, 'queue_age'),
    ({'queue': {'failed': 1}}, 'failed_jobs'),
    ({'storage': {'mismatched': 1}}, 'storage_integrity'),
    ({'storage': {'errors': 1}}, 'storage_verification_unavailable'),
    ({'resources': {'load_per_cpu': 1}}, 'cpu_pressure'),
    ({'resources': {'available_memory_percent': 8}}, 'memory_pressure'),
    ({'resources': {'disk_free_percent': 5}}, 'disk_pressure'),
    ({'collection_errors': 1}, 'monitor_observation_incomplete'),
])
def test_each_actionable_failure_emits_a_specific_local_alert(metric, category):
    result = assess(metric)
    assert result['status'] == 'degraded' and category in {x['category'] for x in result['alerts']}
    assert not result['capacity_verified']


def test_busy_admission_and_membership_denial_do_not_report_logout_or_outage():
    metrics = {'website_ready': True, 'provider_reachable': True, 'admission': {'active': 1, 'limit': 1},
               'events': {'auth_checks': 20, 'auth_denied': 1, 'access_denied': 2, 'auth_unavailable': 0}}
    assert assess(metrics)['status'] == 'ok'


def test_event_summary_excludes_credentials_conversations_and_request_identifiers():
    events = [{'event': 'chat.completed', 'session_id': 'private-id', 'prompt': 'private lyric',
        'password': 'private password', 'performance': {'total_ms': value, 'correction_ms': 200}}
        for value in [1000, 2000, 3000, 4000, 5000]]
    events += [{'event': 'dj.auth_verification', 'outcome': 'unavailable', 'cookie': 'private credential'}]
    result = summarize_events(events)
    assert result['completion_p95_ms'] == 5000 and result['auth_unavailable'] == 1
    assert 'private' not in str(result) and 'session_id' not in result
