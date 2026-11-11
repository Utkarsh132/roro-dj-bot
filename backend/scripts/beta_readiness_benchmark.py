#!/usr/bin/env python3
"""Bounded two-account website-SSO latency capture with synthetic music tasks.

No model restart/cache flush/settings changes, external sources or public load.
Uses the existing loopback website proxy and already signed-in disposable
cookies from a protected fixture file. Receipt measurements are distinguished
from browser paint and provisional streaming text from accepted answers.
"""
import argparse
import asyncio
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from uuid import uuid4
import httpx

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT/'backend'))
from app.services.beta_monitor import percentile

WEBSITE = 'http://127.0.0.1:3000'
PROXY = '/api/dj-bot'
CAPTURE_GAP_SECONDS = 10


def utc(): return datetime.now(timezone.utc).isoformat()
def save(path, report):
    path = Path(path); descriptor = os.open(path, os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, 'w') as handle: json.dump(report, handle, indent=2); handle.write('\n')


def host_snapshot():
    result={'recorded_at_utc':utc(),'logical_cpus':os.cpu_count(),'load_average':list(os.getloadavg())}
    for label,args in [('memory_pressure',['memory_pressure','-Q']),('swap_allocation',['sysctl','vm.swapusage']),
        ('model_process',['ps','-p','7190','-o','pid=,%cpu=,rss=,etime='])]:
        try: result[label]=subprocess.run(args,capture_output=True,text=True,timeout=3).stdout.strip()
        except (OSError,subprocess.TimeoutExpired): result[label]='unavailable'
    return result


def authenticated_client(context):
    # Different fixture producers may call the protected fields differently.
    cookie=context.get('cookie') or context.get('cookieHeader') or context.get('cookie_header')
    csrf=context.get('csrf') or context.get('csrfToken')
    if not isinstance(cookie,str) or not isinstance(csrf,str): raise ValueError('Protected website cookie/CSRF context required')
    return httpx.AsyncClient(base_url=WEBSITE,headers={'Cookie':cookie,'x-roro-csrf':csrf,
        'Origin':WEBSITE},timeout=httpx.Timeout(150),follow_redirects=False,trust_env=False)


def protected_contexts(path):
    path=Path(path).resolve()
    if path.is_relative_to(ROOT) or path.stat().st_mode & 0o077:
        raise ValueError('Credentials must remain0600 outside the repository')
    contexts=json.loads(path.read_text())
    if not isinstance(contexts,dict) or not isinstance(contexts.get('A'),dict):
        raise ValueError('Existing disposable website account A context required')
    return contexts


async def capture(client,case,message,session,phase,studio=None,audio_id=None):
    started=time.perf_counter(); row={'case':case,'phase':phase,'session_id':session,'synthetic_prompt':message,
        'started_at_utc':utc(),'first_progress_event_ms':None,'first_provisional_delta_ms':None,'first_accepted_text_ms':None}
    chunks=[]; events=[]; accepted=None
    try:
        async with client.stream('POST','/api/dj-bot/api/v1/chat/stream',json={'session_id':session,'role':'producer',
            'message':message,'studio':studio,'audio_analysis_id':audio_id,'web':False,'client_turn_id':str(uuid4())}) as response:
            row['status']=response.status_code;row['headers_ms']=round((time.perf_counter()-started)*1000,3)
            if response.status_code!=200:
                body=await response.aread()
                try:row['error_code']=json.loads(body).get('code','http_error')
                except ValueError:row['error_code']='non_json_error'
            else:
                async for line in response.aiter_lines():
                    if not line:continue
                    event=json.loads(line);elapsed=round((time.perf_counter()-started)*1000,3)
                    events.append({'type':event.get('type'),'stage':event.get('stage'),'at_ms':elapsed})
                    if event.get('type')=='status' and row['first_progress_event_ms'] is None:row['first_progress_event_ms']=elapsed
                    if event.get('type')=='delta':
                        if row['first_provisional_delta_ms'] is None:row['first_provisional_delta_ms']=elapsed
                        chunks.append(event.get('text',''))
                    if event.get('type')=='done':accepted=event['response'];row['completion_event_ms']=elapsed
                    if event.get('type')=='error':row['error_code']=event.get('code','stream_error')
    except (httpx.HTTPError,ValueError,KeyError) as error:row['error_code']=type(error).__name__
    row['completion_ms']=round((time.perf_counter()-started)*1000,3);row['events']=events
    if accepted:
        row['provider']=accepted.get('provider');row['quality']=accepted.get('quality');row['performance']=accepted.get('performance',{})
        row['accepted_reply']=accepted['reply'];row['first_accepted_text_ms']=(row['first_provisional_delta_ms'] if (accepted.get('quality') or {}).get('buffered') else row['completion_event_ms'])
        row['citation_markers']=[s.get('marker') for s in accepted.get('sources',[])]
        restored=await client.get('/api/dj-bot/api/v1/sessions/'+session)
        row['readback_status']=restored.status_code
        if restored.status_code==200:
            messages=restored.json().get('messages',[]);row['stored_message_count']=len(messages)
            row['accepted_text_restored']=bool(messages and messages[-1]['content']==accepted['reply'])
    elif not row.get('error_code'):row['error_code']='missing_completion'
    row['completed_at_utc']=utc();return row


async def controlled_probe_load(stop):
    """External client; maximum120 cheap health requests at2RPS, no generations."""
    rows=[]
    async with httpx.AsyncClient(timeout=5,trust_env=False) as client:
        for _ in range(120):
            if stop.is_set():break
            start=time.perf_counter()
            try:r=await client.get('http://127.0.0.1:3000/api/health');code=r.status_code
            except httpx.HTTPError:code=0
            rows.append({'status':code,'ms':round((time.perf_counter()-start)*1000,3)})
            try:await asyncio.wait_for(stop.wait(),timeout=.5)
            except asyncio.TimeoutError:pass
    return rows


async def capture_with_conditions(client,case,message,session,phase,studio=None,audio_id=None):
    """Every measured case, including follow-ups, gets its own bounded load."""
    stop=asyncio.Event()
    load=asyncio.create_task(controlled_probe_load(stop)) if phase=='controlled' else None
    try:
        row=await capture(client,case,message,session,phase,studio,audio_id)
    finally:
        stop.set()
        observations=await load if load else None
    if observations is not None:row['controlled_load']=observations
    return row


def response_evidence(response):
    """Keep statuses, counts and hashes; never dump private response bodies."""
    row={'status':response.status_code,'content_type':response.headers.get('content-type'),
         'retry_after':response.headers.get('retry-after')}
    try:body=response.json()
    except ValueError:return {**row,'category':'non_json_response'}
    if not isinstance(body,dict):return {**row,'category':'invalid_response_shape'}
    code=body.get('code') or (body.get('error') or {}).get('code')
    if isinstance(code,str) and len(code)<=80 and code.isidentifier():row['code']=code
    capacity=body.get('capacity')
    if isinstance(capacity,dict):
        row['capacity']={key:capacity.get(key) for key in ['active','limit','available','queue_depth','queue_limit']}
    if isinstance(body.get('reply'),str):
        row['reply_sha256']=hashlib.sha256(body['reply'].encode()).hexdigest()
        row['reply_characters']=len(body['reply'])
        row['provider']=body.get('provider')
    if isinstance(body.get('messages'),list):
        messages=body['messages'];row['message_count']=len(messages)
        row['message_roles']=[m.get('role') for m in messages if isinstance(m,dict)]
        row['message_sha256']=[hashlib.sha256(m['content'].encode()).hexdigest()
            for m in messages if isinstance(m,dict) and isinstance(m.get('content'),str)]
    return row


async def expected_rejection(client,path,body):
    # An unexpected200 must close immediately rather than consume another
    # complete generation. No automatic retries, sign-in or native fallback.
    async with client.stream('POST',PROXY+path,json=body) as response:
        if response.status_code==200:
            return {'status':200,'category':'unexpected_admission_closed_immediately'}
        await response.aread()
        return response_evidence(response)


def require(check,message):
    if not check:raise RuntimeError(message)


async def acceptance_proof(args,contexts):
    """One cancelled model request plus deterministic recovery; no load run."""
    require(isinstance(contexts.get('B'),dict),'Existing disposable website account B context required')
    started=time.perf_counter();prefix='beta-ready-acceptance-'+uuid4().hex[:12]
    cancelled=prefix+'-cancel';recovery_id=prefix+'-recovery'
    report={'scope':'bounded_local_website_sso_acceptance','phase':'acceptance','started_at_utc':utc(),
        'host_before':host_snapshot(),'capacity_verified':False,'accepted':False,'checks':{},
        'fixture_session_ids':[cancelled,recovery_id,prefix+'-overlap-a',prefix+'-overlap-b'],
        'limits':{'initial_streams':1,'overlap_attempts':2,'recovery_requests':2,'capacity_polls':40},
        'visibility_boundary':'Observed NDJSON events are receipt evidence, not browser paint; the constrained stream is cancelled after generating.',
        'private_boundary':'Existing A/B website cookies only; no sign-in, logout, native fallback or original session enumeration. Response text is hashed.'}
    checks=report['checks']
    try:
        async with authenticated_client(contexts['A']) as a, authenticated_client(contexts['B']) as b:
            identities=[]
            for label,client in [('A',a),('B',b)]:
                me=await client.get(PROXY+'/api/v1/auth/me')
                checks['website_auth_'+label]={'status':me.status_code}
                require(me.status_code==200,'Existing approved website authentication is required')
                identities.append(me.json()['user']['id'])
            checks['distinct_authenticated_identities']=len(set(identities))==2
            require(checks['distinct_authenticated_identities'],'Two distinct disposable website identities are required')
            ready=await a.get(PROXY+'/ready');checks['ready_before']=response_evidence(ready)
            require(ready.json().get('capacity',{}).get('active')==0,'Wait for idle model admission before this isolated proof')
            require(ready.json().get('capacity',{}).get('limit')==1,'The proof requires the existing one-generation admission limit')
            request={'message':'Write exactly 24 lyric lines about a midnight train, lyrics only.',
                'session_id':cancelled,'role':'producer','web':False,'client_turn_id':str(uuid4())}
            events=[];generation_started_at=None
            async with a.stream('POST',PROXY+'/api/v1/chat/stream',json=request) as first:
                checks['initial_stream']={'status':first.status_code,'content_type':first.headers.get('content-type')}
                require(first.status_code==200,'Initial constrained stream was not admitted')
                # Keep this iterator alive during overlap; destroying a temporary
                # iterator would cancel the request before the admission proof.
                lines=first.aiter_lines()
                try:
                    async with asyncio.timeout(15):
                        async for line in lines:
                            if not line:continue
                            event=json.loads(line)
                            events.append({'type':event.get('type'),'stage':event.get('stage'),
                                'at_ms':round((time.perf_counter()-started)*1000,3)})
                            require(event.get('type')!='delta','Constrained provisional text arrived before validation')
                            require(event.get('type') not in {'error','auth_error','done'},'Initial stream ended before generation observation')
                            if event.get('type')=='status' and event.get('stage')=='generating':
                                generation_started_at=time.perf_counter();break
                    require(generation_started_at is not None,'No generation progress observed')
                    ready=await a.get(PROXY+'/ready');checks['ready_during']=response_evidence(ready)
                    require(ready.json().get('capacity',{}).get('active')==1,'First admission ended before overlap checks')
                    for label,client,status,code in [('same_user',a,429,'per_user_busy'),('other_user',b,503,'server_busy')]:
                        overlap={'message':'Give exactly 3 song titles, titles only.','role':'producer','web':False,
                            'session_id':prefix+('-overlap-a' if label=='same_user' else '-overlap-b'),'client_turn_id':str(uuid4())}
                        result=checks[label+'_overlap']=await expected_rejection(client,'/api/v1/chat/stream',overlap)
                        require(result.get('status')==status and result.get('code')==code,'Admission rejection did not match its typed busy result')
                        require(str(result.get('retry_after','')).isdigit(),'Busy response must supply Retry-After')
                    checks['foreign_get']=response_evidence(await b.get(PROXY+'/api/v1/sessions/'+cancelled))
                    checks['foreign_delete']=response_evidence(await b.delete(PROXY+'/api/v1/sessions/'+cancelled))
                    checks['foreign_nonstream']=await expected_rejection(b,'/api/v1/chat',request)
                    checks['foreign_stream']=await expected_rejection(b,'/api/v1/chat/stream',request)
                    require(all(checks[key]['status']==404 for key in ['foreign_get','foreign_delete','foreign_nonstream','foreign_stream']),
                        'Foreign session access must be404 before model admission')
                    checks['cancel_invoked_at_utc']=utc();cancel_started=time.perf_counter()
                finally:
                    await first.aclose()
                    await lines.aclose()
                    checks['progress_before_cancel']=events
                    checks['observed_buffered_delta_count']=sum(e['type']=='delta' for e in events)
            for attempt in range(40):
                ready=await a.get(PROXY+'/ready')
                if ready.json().get('capacity',{}).get('active')==0:break
                await asyncio.sleep(.25)
            checks['ready_after_cancel']=response_evidence(ready)
            checks['cancel_through_capacity_release_ms']=round((time.perf_counter()-cancel_started)*1000,3)
            checks['generation_through_capacity_release_ms']=round((time.perf_counter()-generation_started_at)*1000,3)
            require(ready.json().get('capacity',{}).get('active')==0,'Cancelled request did not release admission within bounded polling')
            history=await a.get(PROXY+'/api/v1/sessions/'+cancelled)
            checks['cancelled_history']=response_evidence(history)
            require(history.status_code==200 and history.json().get('messages')==[],'Cancelled request must not persist either message')
            recovery={'message':'At 108 quarter-note BPM, how long are 6 bars of 3/4?','session_id':recovery_id,
                'role':'producer','web':False,'client_turn_id':str(uuid4())}
            before=time.perf_counter();accepted=await a.post(PROXY+'/api/v1/chat',json=recovery)
            checks['calculation_recovery']=response_evidence(accepted)
            checks['calculation_recovery_ms']=round((time.perf_counter()-before)*1000,3)
            require(accepted.status_code==200,'Deterministic recovery was not accepted')
            checks['calculation_correct']=bool(re.search(r'\b10(?:\.0+)?\s+seconds\b',accepted.json().get('reply','')))
            require(checks['calculation_correct'],'Recovery calculation must establish ten seconds')
            replay=await a.post(PROXY+'/api/v1/chat',json=recovery)
            checks['accepted_replay']=response_evidence(replay)
            original={key:value for key,value in accepted.json().items() if key!='performance'}
            repeated={key:value for key,value in replay.json().items() if key!='performance'}
            checks['replay_accepted_payload_equal']=replay.status_code==200 and original==repeated
            require(checks['replay_accepted_payload_equal'],'Replay must return the same accepted payload')
            history=await a.get(PROXY+'/api/v1/sessions/'+recovery_id)
            checks['recovered_history']=response_evidence(history)
            messages=history.json().get('messages',[]) if history.status_code==200 else []
            checks['exactly_one_accepted_turn']=(len(messages)==2 and [m.get('role') for m in messages]==['user','assistant']
                and messages[0].get('content')==recovery['message'] and messages[1].get('content')==accepted.json()['reply'])
            require(checks['exactly_one_accepted_turn'],'Accepted retry must restore exactly one matching two-message turn')
            checks['foreign_replay']=await expected_rejection(b,'/api/v1/chat',recovery)
            checks['foreign_accepted_history']=response_evidence(await b.get(PROXY+'/api/v1/sessions/'+recovery_id))
            require(checks['foreign_replay']['status']==checks['foreign_accepted_history']['status']==404,'Accepted history and replay must remain private')
            ready=await a.get(PROXY+'/ready');checks['final_ready']=response_evidence(ready)
            require(ready.json().get('capacity',{}).get('active')==0,'Final admission must be idle')
            report['accepted']=True
    except (RuntimeError,httpx.HTTPError,TimeoutError,ValueError,KeyError,TypeError) as error:
        report['failure_category']=type(error).__name__
        report['failure_message']=str(error) if isinstance(error,RuntimeError) else 'Bounded website-SSO proof did not complete'
    finally:
        report['host_after']=host_snapshot();report['completed_at_utc']=utc()
        report['total_ms']=round((time.perf_counter()-started)*1000,3);save(args.output,report)
    return report


def summarize(rows):
    result={}
    for case in sorted({x['case'] for x in rows}):
        selected=[x for x in rows if x['case']==case];good=[x for x in selected if x.get('accepted_text_restored')]
        group={'samples':len(selected),'accepted':len(good),'errors':sum(bool(x.get('error_code')) for x in selected)}
        for field in ['first_progress_event_ms','first_accepted_text_ms','completion_ms']:
            values=[x[field] for x in good if x.get(field) is not None]
            group[field]={'p50':percentile(values,.5),'p95':percentile(values,.95),'worst':max(values) if values else None}
        corrections=[x.get('performance',{}).get('correction_ms',0) for x in good]
        group['correction_ms']={'p50':percentile(corrections,.5),'p95':percentile(corrections,.95),'worst':max(corrections) if corrections else None}
        group['retries']=sum((x.get('quality') or {}).get('retry_count',0) for x in selected);result[case]=group
    return result


async def run(args):
    contexts=protected_contexts(args.cookies)
    if args.phase=='acceptance':return await acceptance_proof(args,contexts)
    report={'scope':'bounded_local_beta_latency','phase':args.phase,'started_at_utc':utc(),
        'host_before':host_snapshot(),'samples':[],'capacity_verified':False,
        'method':'Fresh synthetic sessions, three repetitions by default. Every capture including follow-up receives its own bounded controlled health load in controlled phase. No process-cold/cache-reset claim. p95 uses nearest rank; three samples imply p95=max.',
        'capture_gap_seconds':CAPTURE_GAP_SECONDS,
        'visibility_boundary':'First progress is NDJSON receipt, not screen paint; actual visible waiting/Stop has separate browser evidence.',
        'accepted_boundary':'Ordinary delta text is provisional until done; buffered text is accepted before its first delta.'}
    async with authenticated_client(contexts['A']) as a:
        me=await a.get('/api/dj-bot/api/v1/auth/me')
        if me.status_code!=200:raise ValueError('Disposable existing website authentication must be active')
        for index in range(args.repeats):
            prefix='beta-ready-'+args.phase+'-'+str(index)+'-'+uuid4().hex[:8]
            tasks=[('calculation','At 108 quarter-note BPM, how long are 6 bars of 3/4?',None),
                ('creative','Give exactly 3 song titles, 2 words per title, titles only. Exclude "heart".',None),
                ('studio','In Studio my EQ low shelf is -2 dB at 120 Hz. What does that setting do?',
                    {'filename':'synthetic.wav','eq_db':{'120':-2},'eq_filter_type':'peaking','eq_q':1.1}),
                ('audio','In under 70 words, explain what a measured clipping percentage establishes and what it does not establish about the sound.',None)]
            for case,prompt,studio in tasks:
                session=prefix+'-'+case
                row=await capture_with_conditions(a,case,prompt,session,args.phase,studio)
                report['samples'].append(row);save(args.output,report)
                # Stream plus readback count against the same private budget.
                # Pace the follow-up too; preserve production limits and429s.
                await asyncio.sleep(CAPTURE_GAP_SECONDS)
                if case=='creative' and row.get('accepted_text_restored'):
                    row=await capture_with_conditions(a,'followup','Keep the first two titles; replace only the third with a different two-word title. Titles only.',session,args.phase)
                    report['samples'].append(row);save(args.output,report)
                    await asyncio.sleep(CAPTURE_GAP_SECONDS)
        report['host_after']=host_snapshot();report['summary']=summarize(report['samples']);report['completed_at_utc']=utc();save(args.output,report)
    return report


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--cookies',type=Path,required=True)
    parser.add_argument('--phase',choices=['idle','controlled','acceptance'],required=True);parser.add_argument('--repeats',type=int,default=3)
    parser.add_argument('--output',type=Path,required=True);args=parser.parse_args()
    if not 1<=args.repeats<=3:raise SystemExit('This local capture is capped at three repetitions per phase')
    asyncio.run(run(args))
