"""Numeric-only beta health assessment. Alerts never contain user content."""
import math


def percentile(values, probability):
    ordered = sorted(float(x) for x in values if isinstance(x, (int, float)) and math.isfinite(x))
    return ordered[max(0, math.ceil(probability * len(ordered)) - 1)] if ordered else None


def summarize_events(events):
    checks = [e for e in events if e.get('event') == 'dj.auth_verification']
    completed = [e for e in events if e.get('event') == 'chat.completed']
    latency = [e.get('performance', {}).get('total_ms') for e in completed]
    corrections = [e.get('performance', {}).get('correction_ms') for e in completed]
    return {'auth_checks': len(checks),
        'auth_unavailable': sum(e.get('outcome') == 'unavailable' for e in checks),
        'auth_denied': sum(e.get('outcome') == 'denied' for e in checks),
        'access_denied': sum(e.get('outcome') == 'access_denied' for e in checks),
        'inference_samples': len(completed), 'completion_p95_ms': percentile(latency, .95),
        'correction_p95_ms': percentile(corrections, .95)}


def assess(metrics):
    """Conservative proposed pilot gates; operator reviews rather than auto-repairs.

    One saturated generation is normal admission, not an inference outage. No
    public traffic, historical jobs, data deletion or external alert delivery
    is performed here. Numeric thresholds require deployment-specific review.
    """
    alerts = []
    def add(category, severity='warning', **values):
        alerts.append({'category': category, 'severity': severity, **values})
    if metrics.get('website_ready') is False: add('website_dependency_unavailable', 'critical')
    if metrics.get('provider_reachable') is False: add('inference_unavailable', 'critical')
    logs = metrics.get('events', {})
    n, failures = logs.get('auth_checks', 0), logs.get('auth_unavailable', 0)
    if failures and (n < 10 or failures / n > .01): add('authentication_verification_unavailable', checks=n, failures=failures)
    p95 = logs.get('completion_p95_ms')
    if p95 is not None and p95 > 30_000: add('inference_latency', p95_ms=p95, proposed_threshold_ms=30_000)
    queue = metrics.get('queue', {})
    if queue.get('oldest_runnable_seconds', 0) > 120: add('queue_age', seconds=queue['oldest_runnable_seconds'])
    if queue.get('dead', 0) or queue.get('failed', 0): add('failed_jobs', failed=queue.get('failed', 0), dead=queue.get('dead', 0))
    integrity = metrics.get('storage', {})
    if integrity.get('missing', 0) or integrity.get('mismatched', 0): add('storage_integrity', 'critical', missing=integrity.get('missing', 0), mismatched=integrity.get('mismatched', 0))
    if integrity.get('errors', 0): add('storage_verification_unavailable', errors=integrity['errors'])
    resource = metrics.get('resources', {})
    if resource.get('load_per_cpu', 0) > .75: add('cpu_pressure', load_per_cpu=resource['load_per_cpu'])
    if resource.get('available_memory_percent', 100) < 15: add('memory_pressure', available_percent=resource['available_memory_percent'])
    if resource.get('disk_free_percent', 100) < 20: add('disk_pressure', available_percent=resource['disk_free_percent'])
    if metrics.get('collection_errors', 0): add('monitor_observation_incomplete', errors=metrics['collection_errors'])
    return {'status': 'degraded' if alerts else 'ok', 'alerts': alerts,
        'capacity_verified': False, 'thresholds': 'proposed small-beta gates, not production measurements'}
