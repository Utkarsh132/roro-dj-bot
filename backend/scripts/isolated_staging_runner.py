#!/usr/bin/env python3
"""Explicitly authorized isolated-staging load runner, never a public-site tester.

A protected operator manifest authorizes exact private IP origin and budgets.
Defaults print a workload plan only. TLS verification cannot be disabled.
"""
import argparse
import asyncio
from collections import Counter
from datetime import datetime, timezone
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import random
import re
import time
import ssl
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
from staging_capacity import STAGES, safe_path, workload_plan, percentile

PRIVATE_NETWORKS = tuple(ipaddress.ip_network(value) for value in ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16','fc00::/7'))
PROFILES = ('browse','authenticated','media','ai')


def validate_manifest(data, base_url, profile, duration, rps, concurrency):
    if data.get('environment') != 'isolated-staging' or data.get('not_production') is not True or data.get('operator_authorized') is not True:
        raise ValueError('An operator must explicitly authorize isolated staging, not production.')
    url = urlsplit(base_url)
    if data.get('base_url','').rstrip('/') != base_url.rstrip('/') or url.username or url.password or url.path not in ('','/') or url.query or url.fragment:
        raise ValueError('The origin must exactly match the authorized manifest.')
    try: address = ipaddress.ip_address(url.hostname or '')
    except ValueError as exc: raise ValueError('Use a literal private IP or loopback forward; DNS/public targets are denied.') from exc
    private = any(address.version == network.version and address in network for network in PRIVATE_NETWORKS)
    if not private and not address.is_loopback:
        raise ValueError('Only RFC1918/ULA private IPs or loopback forwards are allowed.')
    if url.scheme != 'https' and not (url.scheme == 'http' and address.is_loopback and data.get('loopback_forward') is True):
        raise ValueError('Staging requires validated HTTPS; HTTP is only an explicitly declared loopback forward.')
    if data.get('verify_tls',True) is not True:
        raise ValueError('TLS verification cannot be bypassed.')
    if profile not in PROFILES or profile not in data.get('allowed_profiles',[]):
        raise ValueError('This workload is not authorized.')
    budgets=data.get('budgets',{})
    if not 0 < duration <= min(3600,float(budgets.get('duration_seconds',0))) or not 0 < rps <= min(50000,float(budgets.get('requests_per_second',0))):
        raise ValueError('Duration/RPS exceed the explicit operator budget.')
    if not 1 <= concurrency <= min(2000,int(budgets.get('concurrent_requests',0))):
        raise ValueError('Concurrency exceeds the operator/generator budget.')
    if not 1 <= int(budgets.get('total_requests',0)) <= 10_000_000 or duration*rps > int(budgets['total_requests']):
        raise ValueError('Declare a total offered-request budget, capped at10million.')
    if profile == 'ai' and duration*rps > 100_000:
        raise ValueError('AI synthetic cleanup IDs are bounded at100000 requests per run.')
    if profile == 'ai' and concurrency > int(budgets.get('ai_global_inflight',0)):
        raise ValueError('AI concurrency has an independent explicit global cap.')
    accounts=data.get('accounts',[])
    if profile != 'browse' and (len(accounts)<2 or any(account.get('synthetic') is not True or not account.get('label') or not account.get('cookie') for account in accounts)):
        raise ValueError('Private workloads require at least two disposable synthetic fixture accounts.')
    paths=data.get('workloads',{}).get(profile,{}).get('paths',[])
    if profile != 'ai' and not paths:
        raise ValueError('Authorize explicit fixture paths for this workload.')
    for path in paths: safe_path(path)
    maximum=int(budgets.get('response_bytes',0))
    if not 1 <= maximum <= 16*1024*1024:
        raise ValueError('Declare a bounded response budget of at most16MiB.')
    return data


def read_manifest(path):
    source=Path(path).resolve()
    if source.is_relative_to(Path(__file__).resolve().parents[2]) or source.stat().st_mode & 0o077:
        raise ValueError('The operator manifest must be0600 and outside the repository.')
    return json.loads(source.read_text())


def verified_range(requested,returned,size,digest,expected):
    ask=re.fullmatch(r'bytes=(\d+)-(\d+)',requested)
    got=re.fullmatch(r'bytes (\d+)-(\d+)/(\d+)',returned or '')
    if not ask or not got or not expected or digest!=expected:return False
    start,end,total=map(int,got.groups())
    ask_start,ask_end=map(int,ask.groups())
    return 0<=start<=end<total and start==ask_start and end==min(ask_end,total-1) and size==end-start+1


async def run(data,base_url,profile,stage,duration,rps,concurrency,transport=None):
    validate_manifest(data,base_url,profile,duration,rps,concurrency)
    if stage not in STAGES: raise ValueError('Unknown session stage.')
    config=data['workloads'][profile]
    active_transfers=int(config.get('active_transfers',0))
    if profile == 'media' and not 1 <= active_transfers <= concurrency:
        raise ValueError('Active transfer simulation must fit the separately authorized concurrency.')
    maximum=int(data['budgets']['response_bytes'])
    timeout=min(180,float(data['budgets'].get('request_timeout_seconds',30)))
    if timeout<=0:raise ValueError('Request deadline must be positive.')
    accounts=data.get('accounts',[])
    statuses,failures=Counter(),Counter()
    counts=Counter({key: 0 for key in ('offered', 'started', 'finished', 'generator_limited', 'http_errors', 'bytes_observed')})
    samples=[];tasks=set();synthetic_ids=[];start=time.perf_counter()
    max_samples=10000
    limits=httpx.Limits(max_connections=concurrency,max_keepalive_connections=concurrency)
    tls=ssl.create_default_context(cafile=data.get('ca_bundle'))
    async with httpx.AsyncClient(base_url=base_url,timeout=timeout,trust_env=False,verify=tls,follow_redirects=False,limits=limits,transport=transport) as client:
        async def request(index):
            before=time.perf_counter();counts['started']+=1
            account=accounts[index%len(accounts)] if accounts else {}
            headers={'user-agent':'RORO-authorized-isolated-staging/2026-10-12','origin':base_url.rstrip('/')}
            if account:headers['cookie']=account['cookie']
            method,path,options='GET',config.get('paths',['/'])[index%len(config.get('paths',['/']))],{}
            if profile=='media':headers['range']=config.get('range','bytes=0-65535')
            if profile=='ai':
                method,path='POST','/api/dj-bot/api/v1/chat/stream'
                session='staging-synthetic-'+uuid4().hex;synthetic_ids.append({'session_id':session,'account_label':account['label']})
                headers['x-roro-csrf']=account.get('csrf','')
                options={'json':{'session_id':session,'client_turn_id':str(uuid4()),'role':'producer','message':config.get('synthetic_prompt','Write exactly four lyric lines about a fictional late-night train. Lyrics only.')}}
            digest,size,line_buffer=hashlib.sha256(),0,b'';done=False
            try:
                async with asyncio.timeout(timeout):
                    async with client.stream(method,path,headers=headers,**options) as response:
                        statuses[str(response.status_code)]+=1
                        if response.status_code>=400:counts['http_errors']+=1
                        async for chunk in response.aiter_bytes():
                            size+=len(chunk)
                            if size>maximum:failures['response_limit']+=1;break
                            digest.update(chunk)
                            if profile=='ai':
                                line_buffer+=chunk
                                while b'\n' in line_buffer:
                                    line,line_buffer=line_buffer.split(b'\n',1)
                                    if line:
                                        try:
                                            event=json.loads(line)
                                            if event.get('type')=='done':done=True
                                            if event.get('type')=='error':failures['ai_event_error']+=1
                                        except (ValueError,AttributeError):failures['invalid_ndjson']+=1
                        counts['bytes_observed']+=size
                        if profile=='media':
                            expected=config.get('expected_range_sha256',{}).get(path)
                            if response.status_code!=206 or size>maximum or not verified_range(headers['range'],response.headers.get('content-range'),size,digest.hexdigest(),expected):
                                failures['range_not_verified']+=1
                            else:counts['ranges_verified']+=1
                        if profile=='ai' and not done:failures['ai_no_completion']+=1
            except (httpx.HTTPError,TimeoutError) as exc:failures[type(exc).__name__]+=1
            finally:
                elapsed=(time.perf_counter()-before)*1000
                counts['finished']+=1
                if len(samples)<max_samples:samples.append(elapsed)
                else:
                    replace=random.randrange(counts['finished'])
                    if replace<max_samples:samples[replace]=elapsed
        index=0
        while True:
            now=time.perf_counter()-start
            if now>=duration:break
            due=index/rps
            if due>now:await asyncio.sleep(min(due-now,.1));continue
            counts['offered']+=1
            cap=active_transfers if profile=='media' else concurrency
            if len(tasks)>=cap:counts['generator_limited']+=1
            else:
                task=asyncio.create_task(request(index));tasks.add(task);task.add_done_callback(tasks.discard)
            index+=1
            if index%100==0:await asyncio.sleep(0)
        if tasks:await asyncio.gather(*tuple(tasks))
    elapsed=time.perf_counter()-start
    return {'scope':'authorized_isolated_staging','capacity_verified':False,'profile':profile,'planned_sessions':stage,
        'configured':{'duration_seconds':duration,'rps':rps,'concurrency':concurrency,'active_transfers':active_transfers,
            'ai_global_inflight':data['budgets'].get('ai_global_inflight')},
        'counts':dict(counts),'status_counts':dict(statuses),'failure_categories':dict(failures),
        'elapsed_seconds':round(elapsed,3),'finished_requests_per_second':round(counts['finished']/elapsed,3),
        'observed_bytes_per_second':round(counts['bytes_observed']/elapsed,3),
        'latency_ms':{'p50':percentile(samples,.5),'p95':percentile(samples,.95),'p99':percentile(samples,.99),'sample_count':len(samples)},
        'synthetic_sessions_for_cleanup':synthetic_ids,
        'limitations':'HTTP workloads do not emulate50k persistent browser connections, render mobile UI or validate financial flows. Generator-limited offers are reported, not hidden. AI completion needs accepted-history readback separately. No capacity claim follows automatically.'}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--execute-isolated-staging',action='store_true')
    parser.add_argument('--isolation-manifest')
    parser.add_argument('--base-url')
    parser.add_argument('--profile',choices=PROFILES,default='browse')
    parser.add_argument('--stage',type=int,choices=STAGES,default=1000)
    parser.add_argument('--rps',type=float)
    parser.add_argument('--duration',type=float)
    parser.add_argument('--concurrency',type=int)
    parser.add_argument('--output')
    args=parser.parse_args()
    if args.execute_isolated_staging:
        if not args.isolation_manifest or not args.base_url or args.rps is None or args.duration is None or args.concurrency is None:
            parser.error('Execution needs an operator manifest, exact origin and explicit RPS/duration/concurrency.')
        report=asyncio.run(run(read_manifest(args.isolation_manifest),args.base_url,args.profile,args.stage,args.duration,args.rps,args.concurrency))
    else:report={'scope':'plan_only_no_network','capacity_verified':False,'workloads':list(PROFILES),'stages':[workload_plan(stage) for stage in STAGES]}
    report['recorded_at_utc']=datetime.now(timezone.utc).isoformat()
    encoded=json.dumps(report,indent=2)
    if args.output:
        descriptor=os.open(args.output,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(descriptor,'w') as handle:handle.write(encoded+'\n')
    else:print(encoded)


if __name__=='__main__':main()
