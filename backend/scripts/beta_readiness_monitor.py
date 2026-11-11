#!/usr/bin/env python3
"""One bounded local numeric health/alert capture; never external delivery.

Run by a local supervisor every minute after reviewing thresholds. Inference
health performs no generation. The collector has read-only data operations,
bounded streaming integrity samples and no remediation/deletion side effects.
"""
import argparse
from datetime import datetime, timezone, timedelta
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'backend'))
from app.services.beta_monitor import summarize_events, assess


def recent_events(path):
    if path is None: return []
    path = path.resolve()
    if not path.is_relative_to(ROOT / 'backend/evaluation') or not path.is_file():
        raise ValueError('Only an explicit local evaluation log is accepted')
    # A bounded tail; only numeric allowlisted fields are retained.
    with path.open('rb') as handle:
        handle.seek(max(0, path.stat().st_size - 1024 * 1024)); lines = handle.read().decode(errors='replace').splitlines()
    after = datetime.now(timezone.utc) - timedelta(minutes=15); events = []
    for line in lines:
        try:
            event = json.loads(line)
            timestamp = datetime.fromisoformat(event.get('timestamp', '').replace('Z', '+00:00'))
            if timestamp < after: continue
            if event.get('event') not in {'dj.auth_verification', 'chat.completed'}: continue
            events.append({key: event[key] for key in ('event', 'outcome', 'performance') if key in event})
        except (ValueError, TypeError, KeyError): continue
    return events


def snapshot(log=None):
    metrics = {'collection_errors': 0}
    try:
        with urllib.request.urlopen('http://127.0.0.1:3000/api/health', timeout=5) as response:
            metrics['website_ready'] = response.status == 200 and json.load(response).get('status') == 'ok'
    except Exception: metrics['website_ready'] = False
    try:
        try: response = urllib.request.urlopen('http://127.0.0.1:8000/ready', timeout=5)
        except urllib.error.HTTPError as error: response = error  # Busy is a valid readiness body.
        with response: body = json.load(response)
        metrics['provider_reachable'] = body.get('provider_reachable') is True
        metrics['admission'] = {key: body.get('capacity', {}).get(key) for key in ('active', 'limit', 'queue_limit')}
    except Exception: metrics['provider_reachable'] = False
    try:
        result = subprocess.run(['node', '--conditions=react-server', '--import', 'tsx', '-r', 'dotenv/config',
            'scripts/beta-health-snapshot.ts'], cwd=ROOT/'main website', capture_output=True, text=True, timeout=30)
        metrics.update(json.loads(result.stdout.splitlines()[-1]))
    except Exception: metrics['collection_errors'] += 1
    try: metrics['events'] = summarize_events(recent_events(log))
    except Exception: metrics['collection_errors'] += 1
    disk = shutil.disk_usage(ROOT)
    resources = {'load_per_cpu': round(os.getloadavg()[0] / (os.cpu_count() or 1), 3),
        'disk_free_percent': round(100 * disk.free / disk.total, 2)}
    if sys.platform == 'darwin':
        import re
        try:
            out = subprocess.run(['memory_pressure', '-Q'], capture_output=True, text=True, timeout=5).stdout
            resources['available_memory_percent'] = int(re.search(r'System-wide memory free percentage:\s*(\d+)%', out).group(1))
        except Exception: metrics['collection_errors'] += 1
    metrics['resources'] = resources
    return {'captured_at_utc': datetime.now(timezone.utc).isoformat(), 'scope': 'verified_local_services_numeric_only',
        'metrics': metrics, **assess(metrics), 'external_alert_delivery': False,
        'storage_scope': 'latest four READY assets, hash cap32MiB each; not a full inventory audit'}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__); parser.add_argument('--log', type=Path); parser.add_argument('--output', type=Path)
    args = parser.parse_args(); report = snapshot(args.log); text = json.dumps(report, indent=2)+'\n'
    if args.output:
        descriptor = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, 'w') as handle: handle.write(text)
    else: print(text)
