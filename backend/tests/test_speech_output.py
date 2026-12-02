"""Committed synthetic rows and controlled workers; not neural listening proof."""
import asyncio
from contextlib import contextmanager
from datetime import timedelta
import io
import sys
from uuid import uuid4
import wave
from fastapi.testclient import TestClient
import pytest
from app.config import Settings
from app.main import app, get_current_auth, settings as app_settings
from app.speech_routes import get_speech_manager
from app.services.auth import AuthContext, DUMMY_HASH, token_digest
from app.services import speech
from app.db.models import AcceptedChatTurnModel, AuthSessionModel, ChatMessageModel, ChatSessionModel, UserModel, utc_now
from app.schemas import CreativeProfile
REPLY='At 128 BPM, try a minus 3 dB EQ adjustment. Compare the same passage at matched volume.'

def audio_bytes():
    with io.BytesIO() as stream:
        with wave.open(stream,'wb') as wav:
            wav.setnchannels(1);wav.setsampwidth(2);wav.setframerate(24000);wav.writeframes(b'\x10\x00\xf0\xff'*1200)
        return stream.getvalue()

class Worker:
    def __init__(self):self.calls=[];self.closed=0;self.block=None;self.fail=False
    async def synthesize(self,identifier,text,voice):
        self.calls.append((identifier,text,voice))
        if self.block:await self.block.wait()
        if self.fail:raise speech.SpeechError('speech_worker_failed')
        return audio_bytes(),100,12.0
    async def close(self):self.closed+=1

@pytest.fixture
def source(isolated_api_storage):
    repo=isolated_api_storage;turn=str(uuid4())
    with repo.session_factory() as db,db.begin():
        db.add(ChatSessionModel(id='speech-owned',owner_id=repo.auth.user_id,role='dj',profile=CreativeProfile(role='dj').model_dump(mode='json'),version=1));db.flush()
        db.add_all([ChatMessageModel(session_id='speech-owned',role='user',content='Synthetic question.'),ChatMessageModel(session_id='speech-owned',role='assistant',content=REPLY)])
        db.add(AcceptedChatTurnModel(session_id='speech-owned',client_turn_id=turn,request_fingerprint='b'*64,response_data={'reply':REPLY,'sources':[]}))
    return repo,turn

@pytest.fixture
def config(tmp_path):
    assets=tmp_path/'assets';assets.mkdir();(assets/'manifest.json').write_text('{"model_revision":"synthetic-only"}')
    worker=tmp_path/'worker.py';worker.write_text('# controlled worker')
    return Settings(speech_enabled=True,speech_python=sys.executable,speech_assets_path=str(assets),speech_worker_path=str(worker))

@contextmanager
def client_for(config,worker=None):
    manager=speech.SpeechManager(config,worker=worker or Worker());app.dependency_overrides[get_speech_manager]=lambda:manager
    try:
        with TestClient(app,base_url='https://testserver') as client:
            try:yield client,manager
            finally:client.portal.call(manager.close)
    finally:app.dependency_overrides.pop(get_speech_manager,None)

def finish(client,manager,identifier):
    async def wait():await asyncio.shield(manager.jobs[identifier].task)
    client.portal.call(wait)
    return client.get('/api/v1/speech/jobs/'+identifier)

def payload(turn,**kw):return {'session_id':'speech-owned','client_turn_id':turn,'voice':'female',**kw}

def test_committed_text_audio_only_no_chat_save_or_usage(source,config):
    repo,turn=source
    with client_for(config) as (client,manager):
        made=client.post('/api/v1/speech/jobs',json=payload(turn));assert made.status_code==200
        done=finish(client,manager,made.json()['job_id']);assert done.json()['state']=='ready'
        assert done.json()['complete'] and done.json()['chunks']
        audio=client.get(done.json()['chunks'][0]['url']);assert audio.status_code==200 and audio.content==audio_bytes()
        assert audio.headers['content-type'].startswith('audio/wav') and 'no-store' in audio.headers['cache-control']
        assert 'Synthetic question' not in ''.join(c[1] for c in manager.worker.calls)
        assert [m['content'] for m in repo.get_session_with_messages('speech-owned')['messages']]==['Synthetic question.',REPLY]
        from sqlalchemy import select,func
        from app.db.models import CopilotRequestLeaseModel,CopilotUsageDayModel
        with repo.session_factory() as db:
            assert db.scalar(select(func.count()).select_from(AcceptedChatTurnModel))==1
            assert db.scalar(select(func.count()).select_from(CopilotRequestLeaseModel))==0
            assert db.scalar(select(func.count()).select_from(CopilotUsageDayModel))==0

def test_history_index_and_only_saved_assistant_rows(source,config):
    repo,turn=source;assert 'message_id' not in repo.get_session_with_messages('speech-owned')['messages'][1]
    with client_for(config) as (client,manager):
        index=client.get('/api/v1/speech/messages?session_id=speech-owned');assert index.status_code==200
        row=index.json()['messages'][0];assert row['index']==1 and len(row['content_sha256'])==64
        made=client.post('/api/v1/speech/jobs',json={'session_id':'speech-owned','message_id':row['message_id'],'voice':'male'});assert made.status_code==200
        assert finish(client,manager,made.json()['job_id']).json()['voice']=='male'
        assert all(c[2]=='male' for c in manager.worker.calls)
        assert client.post('/api/v1/speech/jobs',json={'session_id':'speech-owned','message_id':row['message_id']-1}).status_code==404
        assert client.post('/api/v1/speech/jobs',json=payload(str(uuid4()))).status_code==404

def test_duplicate_reuses_private_audio_voice_change_synthesizes(source,config):
    _,turn=source
    with client_for(config) as (client,manager):
        a=client.post('/api/v1/speech/jobs',json=payload(turn)).json();finish(client,manager,a['job_id']);count=len(manager.worker.calls)
        b=client.post('/api/v1/speech/jobs',json=payload(turn)).json();assert a['job_id']!=b['job_id'] and b['cache_reused'] and len(manager.worker.calls)==count
        c=client.post('/api/v1/speech/jobs',json=payload(turn,voice='male')).json();assert c['job_id']!=a['job_id'];finish(client,manager,c['job_id'])
        assert speech.VOICES=={'female':'af_heart','male':'am_michael'}

def test_guest_csrf_and_foreign_owner_denial(source,config):
    repo,turn=source
    with client_for(config) as (client,manager):
        job=client.post('/api/v1/speech/jobs',json=payload(turn)).json();finish(client,manager,job['job_id'])
        foreign=AuthContext('foreign','foreign-user','c'*64,'native',utc_now()+timedelta(hours=1))
        with repo.session_factory() as db,db.begin():
            db.add(UserModel(id=foreign.user_id,username=foreign.username,password_hash=DUMMY_HASH));db.flush();db.add(AuthSessionModel(token_hash=foreign.token_hash,user_id=foreign.user_id,client='native',expires_at=foreign.expires_at))
        app.dependency_overrides[get_current_auth]=lambda:foreign
        assert client.get('/api/v1/speech/messages?session_id=speech-owned').status_code==404
        assert client.post('/api/v1/speech/jobs',json=payload(turn)).status_code==404
        for path in ('/api/v1/speech/jobs/'+job['job_id'],'/api/v1/speech/jobs/'+job['job_id']+'/chunks/0'):assert client.get(path).status_code==404
        assert client.delete('/api/v1/speech/jobs/'+job['job_id']).status_code==404
        app.dependency_overrides.pop(get_current_auth)
        assert client.get('/api/v1/speech/status').status_code==401
        assert client.post('/api/v1/speech/jobs',json=payload(turn)).status_code==401
        with repo.session_factory() as db,db.begin():db.add(AuthSessionModel(token_hash=token_digest('s'*43),user_id=repo.auth.user_id,client='web',csrf_token='c'*43,expires_at=utc_now()+timedelta(hours=1)))
        client.cookies.set(app_settings.auth_cookie_name,'s'*43)
        assert client.post('/api/v1/speech/jobs',json=payload(turn),headers={'Origin':'https://testserver'}).status_code==403
        assert client.post('/api/v1/speech/jobs',json=payload(turn),headers={'Origin':'https://foreign.invalid','X-CSRF-Token':'c'*43}).status_code==403

@pytest.mark.parametrize('field,value',[('voice','unknown'),('text','Never trust browser text.'),('message_id',2)])
def test_no_browser_text_or_invalid_selectors(source,config,field,value):
    _,turn=source
    with client_for(config) as (client,manager):
        assert client.post('/api/v1/speech/jobs',json={**payload(turn),field:value}).status_code==422
        assert not manager.worker.calls

def test_revocation_denies_cached_audio_and_cancels(source,config):
    repo,turn=source
    with client_for(config) as (client,manager):
        job=client.post('/api/v1/speech/jobs',json=payload(turn)).json();finish(client,manager,job['job_id'])
        with repo.session_factory() as db,db.begin():db.get(AuthSessionModel,repo.auth.token_hash).revoked_at=utc_now()
        assert client.get('/api/v1/speech/jobs/'+job['job_id']+'/chunks/0').status_code==401
        assert manager.jobs[job['job_id']].state=='cancelled'

def test_failed_worker_retry_only_speech_preserves_conversation(source,config):
    repo,turn=source;worker=Worker();worker.fail=True
    with client_for(config,worker) as (client,manager):
        job=client.post('/api/v1/speech/jobs',json=payload(turn)).json();assert finish(client,manager,job['job_id']).json()['state']=='failed'
        worker.fail=False;retry=client.post('/api/v1/speech/jobs',json=payload(turn)).json()
        assert retry['job_id']!=job['job_id'] and finish(client,manager,retry['job_id']).json()['complete']
        assert len(repo.get_session_with_messages('speech-owned')['messages'])==2

@pytest.mark.asyncio
async def test_one_active_no_queue_cancel_fences_late_results(source,config):
    repo,turn=source;worker=Worker();worker.block=asyncio.Event();manager=speech.SpeechManager(config,worker=worker)
    try:
        job=await manager.create(repo,'speech-owned',{'client_turn_id':turn},'female');await asyncio.sleep(.02)
        with pytest.raises(speech.SpeechError,match='speech_busy'):await manager.create(repo,'speech-owned',{'client_turn_id':turn},'male')
        await manager.cancel(job);assert job.state=='cancelled' and not job.chunks and manager.active is None and worker.closed==1
        worker.block=None;next_job=await manager.create(repo,'speech-owned',{'client_turn_id':turn},'male');await next_job.task;assert next_job.state=='ready'
    finally:await manager.close()

@pytest.mark.asyncio
async def test_cancel_before_run_first_tick_releases_slot(source,config):
    repo,turn=source;worker=Worker();manager=speech.SpeechManager(config,worker=worker)
    try:
        job=await manager.create(repo,'speech-owned',{'client_turn_id':turn},'female')
        # No scheduler yield between returning the new job and Stop.
        await manager.cancel(job)
        assert job.task.done() and job.state=='cancelled' and not job.chunks
        assert manager.active is None and worker.closed==1
        next_job=await manager.create(repo,'speech-owned',{'client_turn_id':turn},'male')
        await next_job.task;assert next_job.state=='ready'
    finally:await manager.close()

@pytest.mark.asyncio
@pytest.mark.parametrize('disconnect_cancel_request',[False,True])
async def test_repeated_stop_joins_watch_and_worker_cleanup(source,config,disconnect_cancel_request):
    repo,turn=source;worker=Worker();worker.block=asyncio.Event()
    manager=speech.SpeechManager(config,worker=worker)
    watching=asyncio.Event();cleaning=asyncio.Event();release=asyncio.Event();stops=[]
    async def watch(job):
        watching.set()
        try:await asyncio.Event().wait()
        finally:cleaning.set();await release.wait()
    manager._watch=watch
    try:
        request_id=str(uuid4())
        job=await manager.create(repo,'speech-owned',{'client_turn_id':turn},'female',request_id)
        await asyncio.wait_for(watching.wait(),1)
        stops.append(asyncio.create_task(manager.cancel(job)))
        await asyncio.wait_for(cleaning.wait(),1)
        stops.append(asyncio.create_task(manager.cancel_request(repo.auth.user_id,request_id)))
        if disconnect_cancel_request:stops[0].cancel()
        await asyncio.sleep(.02)
        assert manager.active==job.id and worker.closed==0 and not job.task.done()
        assert all(not task.done() for task in stops)
        release.set();await asyncio.wait_for(asyncio.gather(*stops),1)
        assert manager.active is None and worker.closed==1 and job.state=='cancelled' and not job.chunks
        worker.block=None;next_job=await manager.create(repo,'speech-owned',{'client_turn_id':turn},'male')
        await next_job.task;assert next_job.state=='ready'
    finally:
        release.set();await asyncio.gather(*stops,return_exceptions=True);await manager.close()

@pytest.mark.asyncio
async def test_stop_after_ready_before_watch_cleanup_releases_slot(source,config):
    repo,turn=source;worker=Worker();manager=speech.SpeechManager(config,worker=worker)
    cleaning=asyncio.Event();release=asyncio.Event();stop=None
    async def watch(job):
        try:await asyncio.Event().wait()
        finally:cleaning.set();await release.wait()
    manager._watch=watch
    try:
        job=await manager.create(repo,'speech-owned',{'client_turn_id':turn},'female')
        await asyncio.wait_for(cleaning.wait(),1)
        assert job.state=='ready' and job.chunks
        stop=asyncio.create_task(manager.cancel(job));await asyncio.sleep(.02)
        assert manager.active==job.id and not stop.done() and not job.chunks
        release.set();await asyncio.wait_for(stop,1)
        assert job.state=='cancelled' and manager.active is None and worker.closed==1
        next_job=await manager.create(repo,'speech-owned',{'client_turn_id':turn},'male')
        await next_job.task;assert next_job.state=='ready'
    finally:
        release.set()
        if stop is not None:await asyncio.gather(stop,return_exceptions=True)
        await manager.close()

@pytest.mark.asyncio
async def test_early_stop_tombstone_prevents_orphan(source,config):
    repo,turn=source;worker=Worker();manager=speech.SpeechManager(config,worker=worker);identifier=str(uuid4())
    try:
        await manager.cancel_request(repo.auth.user_id,identifier)
        with pytest.raises(speech.SpeechError,match='speech_cancelled'):await manager.create(repo,'speech-owned',{'client_turn_id':turn},'female',identifier)
        assert not worker.calls and manager.active is None
    finally:await manager.close()

@pytest.mark.asyncio
async def test_revision_watch_rejects_late_audio(source,config):
    repo,turn=source;worker=Worker();worker.block=asyncio.Event();manager=speech.SpeechManager(config,worker=worker)
    try:
        job=await manager.create(repo,'speech-owned',{'client_turn_id':turn},'female');await asyncio.sleep(.02)
        with repo.session_factory() as db,db.begin():db.get(ChatSessionModel,'speech-owned').version=2
        await asyncio.wait_for(job.task,2);assert job.state=='failed' and job.error=='speech_answer_changed' and not job.chunks and manager.active is None
    finally:await manager.close()

@pytest.mark.asyncio
async def test_transient_cache_expires(source,config):
    repo,turn=source;clock=[100.0];manager=speech.SpeechManager(config.model_copy(update={'speech_cache_ttl_seconds':1}),worker=Worker(),clock=lambda:clock[0])
    try:
        job=await manager.create(repo,'speech-owned',{'client_turn_id':turn},'female');await job.task;clock[0]+=2
        with pytest.raises(speech.SpeechError,match='speech_not_found'):manager.owned(job.id,repo.auth.user_id)
        assert not manager.jobs
    finally:await manager.close()

@pytest.mark.asyncio
async def test_chunks_publish_in_order_before_whole_answer_finishes(source,config,monkeypatch):
    from types import SimpleNamespace
    import app.services.speech_text as formatting
    monkeypatch.setattr(formatting,'prepare_speech',lambda *a,**kw:SimpleNamespace(text='First. Second. Third.',chunks=('First.','Second.','Third.'),version='controlled-order'))
    barrier=asyncio.Event()
    class OrderedWorker(Worker):
        async def synthesize(self,identifier,text,voice):
            self.calls.append((identifier,text,voice))
            if len(self.calls)==2:await barrier.wait()
            return audio_bytes(),100,1
    repo,turn=source;worker=OrderedWorker();manager=speech.SpeechManager(config,worker=worker)
    try:
        job=await manager.create(repo,'speech-owned',{'client_turn_id':turn},'female')
        async def first():
            while len(worker.calls)<2:await asyncio.sleep(.005)
        await asyncio.wait_for(first(),1)
        assert job.state=='synthesizing' and len(job.chunks)==1 and not job.manifest()['complete']
        assert job.manifest()['chunks'][0]['index']==0
        barrier.set();await job.task
        assert [c[1] for c in worker.calls]==['First.','Second.','Third.']
        assert [c['index'] for c in job.manifest()['chunks']]==[0,1,2] and job.manifest()['complete']
    finally:await manager.close()

@pytest.mark.asyncio
async def test_deadline_drains_worker_and_releases_only_speech_slot(source,config):
    repo,turn=source;worker=Worker();worker.block=asyncio.Event();manager=speech.SpeechManager(config.model_copy(update={'speech_timeout_seconds':.05}),worker=worker)
    try:
        job=await manager.create(repo,'speech-owned',{'client_turn_id':turn},'female');await asyncio.wait_for(job.task,1)
        assert job.state=='failed' and job.error=='speech_synthesis_timeout' and not job.chunks and worker.closed==1 and manager.active is None
    finally:await manager.close()

@pytest.mark.asyncio
async def test_revoked_session_during_synthesis_clears_unpublished_audio(source,config):
    repo,turn=source;worker=Worker();worker.block=asyncio.Event();manager=speech.SpeechManager(config,worker=worker)
    try:
        job=await manager.create(repo,'speech-owned',{'client_turn_id':turn},'female');await asyncio.sleep(.02)
        with repo.session_factory() as db,db.begin():db.get(AuthSessionModel,repo.auth.token_hash).revoked_at=utc_now()
        await asyncio.wait_for(job.task,2)
        assert job.state=='failed' and job.error=='speech_authorization_failed' and not job.chunks and manager.active is None
    finally:await manager.close()

@pytest.mark.asyncio
async def test_idle_cleanup_is_joined_before_new_worker_admission(source,config):
    repo,turn=source;worker=Worker();manager=speech.SpeechManager(config,worker=worker);entered=asyncio.Event();release=asyncio.Event()
    async def reap():
        entered.set()
        # Mirror owned-child draining that ignores outer cancellation until its
        # process fence has finished; create must join it rather than overlap.
        while not release.is_set():
            try:await asyncio.shield(release.wait())
            except asyncio.CancelledError:continue
    manager.idle=asyncio.create_task(reap());await entered.wait()
    create=asyncio.create_task(manager.create(repo,'speech-owned',{'client_turn_id':turn},'female'))
    try:
        await asyncio.sleep(.03);assert manager.admitting and not worker.calls and manager.active is None
        with pytest.raises(speech.SpeechError,match='speech_busy'):await manager.create(repo,'speech-owned',{'client_turn_id':turn},'male')
        release.set();job=await create;await job.task;assert job.state=='ready'
    finally:
        release.set();await asyncio.gather(create,return_exceptions=True);await manager.close()

@pytest.mark.asyncio
async def test_owned_stdio_worker_framing_voice_mapping_and_environment(config,monkeypatch):
    import base64,json
    original=speech.asyncio.create_subprocess_exec;children=[];requests=[]
    wav=base64.b64encode(audio_bytes()).decode()
    code="import sys,json;\nfor line in sys.stdin:\n x=json.loads(line); print(json.dumps({'id':x['id'],'ok':True,'audio_base64':"+repr(wav)+",'coverage_ok':True,'synthesis_ms':3.0}),flush=True)"
    async def launch(*args,**kw):
        assert args[0]==sys.executable and kw['start_new_session'] is True
        assert kw['env']['HF_HUB_OFFLINE']=='1' and kw['env']['OMP_NUM_THREADS']=='1'
        assert not any('SECRET' in k or k.endswith('TOKEN') or 'PROXY' in k for k in kw['env'])
        p=await original(sys.executable,'-u','-c',code,**kw);children.append(p);return p
    monkeypatch.setattr(speech.asyncio,'create_subprocess_exec',launch)
    worker=speech.SpeechWorker(config)
    try:
        data,duration,_=await worker.synthesize('owned:0','Synthetic fresh text.','male')
        assert data==audio_bytes() and duration==100 and children[0].returncode is None
    finally:await worker.close()
    assert children[0].returncode is not None

@pytest.mark.asyncio
async def test_cancellation_during_spawn_acquires_and_drains_child(config,monkeypatch):
    original=speech.asyncio.create_subprocess_exec;entered=asyncio.Event();release=asyncio.Event();children=[]
    async def launch(*args,**kw):
        entered.set();await release.wait()
        child=await original(sys.executable,'-u','-c','import time;time.sleep(30)',**kw);children.append(child);return child
    monkeypatch.setattr(speech.asyncio,'create_subprocess_exec',launch)
    worker=speech.SpeechWorker(config);work=asyncio.create_task(worker.synthesize('owned:0','Synthetic.','female'));await entered.wait();work.cancel();release.set()
    try:
        with pytest.raises(asyncio.CancelledError):await work
        assert worker.process is children[0]
    finally:await worker.close()
    assert children[0].returncode is not None and worker.process is None

@pytest.mark.asyncio
async def test_late_old_cancellation_does_not_cancel_cached_replay(source,config):
    repo,turn=source;worker=Worker();manager=speech.SpeechManager(config,worker=worker);old_request,new_request=str(uuid4()),str(uuid4())
    try:
        old=await manager.create(repo,'speech-owned',{'client_turn_id':turn},'female',old_request);await old.task
        size=manager._cache_size();calls=len(worker.calls)
        replay=await manager.create(repo,'speech-owned',{'client_turn_id':turn},'female',new_request)
        assert replay.id!=old.id and replay.state=='ready' and replay.cache_reused
        assert manager._cache_size()==size and len(worker.calls)==calls
        await manager.cancel_request(repo.auth.user_id,old_request)
        assert old.state=='cancelled' and replay.state=='ready' and replay.chunks
        assert (await manager.checked(replay.id,repo)).manifest()['complete']
    finally:await manager.close()

@pytest.mark.asyncio
async def test_same_request_uuid_is_idempotent_and_cannot_change_answer_parameters(source,config):
    repo,turn=source;worker=Worker();manager=speech.SpeechManager(config,worker=worker);identifier=str(uuid4())
    try:
        job=await manager.create(repo,'speech-owned',{'client_turn_id':turn},'female',identifier)
        repeat=await manager.create(repo,'speech-owned',{'client_turn_id':turn},'female',identifier)
        assert repeat.id==job.id
        with pytest.raises(speech.SpeechError,match='speech_request_changed'):
            await manager.create(repo,'speech-owned',{'client_turn_id':turn},'male',identifier)
        await job.task
    finally:await manager.close()

def test_frequent_speech_reads_do_not_consume_shared_chat_rate(source,config):
    _,turn=source
    with client_for(config) as (client,manager):
        for _ in range(65):assert client.get('/api/v1/speech/status').status_code==200
        # auth/me still has its normal allowance after >60 speech checks.
        assert client.get('/api/v1/auth/me').status_code==200
        made=client.post('/api/v1/speech/jobs',json=payload(turn));assert made.status_code==200
        assert finish(client,manager,made.json()['job_id']).json()['complete']

@pytest.mark.asyncio
async def test_idle_private_audio_expires_without_another_request(source,config):
    repo,turn=source;manager=speech.SpeechManager(config.model_copy(update={'speech_cache_ttl_seconds':.02}),worker=Worker())
    try:
        job=await manager.create(repo,'speech-owned',{'client_turn_id':turn},'female');await job.task
        async def removed():
            while job.id in manager.jobs:await asyncio.sleep(.01)
        await asyncio.wait_for(removed(),1)
        assert manager._cache_size()==0
    finally:await manager.close()
