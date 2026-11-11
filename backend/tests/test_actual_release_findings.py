"""Retained synthetic failures; controlled transports, never live inference/data."""
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from app.main import app,get_orchestrator
from app.services.evaluation_capture import capture_candidate
from app.services.response_contract import contract_for_request,validate_response
from app.services.production_claims import validate_production_claims,DETECTOR_RULE
from test_bounded_completion_flow import setup_flow,submit,accounting,TITLE
from test_production_claims import SOURCE

TITLE_TASK='Give three original two-word track titles about a railway platform. Titles only. Exclude "heart".'
FIRST='Steel Tracks\nGrey Platform\nTrain Whistle'
REVISION='Make it four instead; keep the other requirements.'
BAD_REVISION='I need more information to fulfill this request. Please provide the original request you would like me to modify to make it four instead.'
FOUR=FIRST+'\nEmpty Rails'
DETECTOR_TASK='In Ableton Compressor, what changes when I high-pass the internal detector signal? In at most 85 words, distinguish this from putting a high-pass EQ in the main audio path and from selecting an external key.'
BAD_DETECTOR='High-passing the internal detector signal in Ableton Compressor reduces low-frequency content that *triggers* gain reduction, without affecting the main audio output.\n\nThis differs from main audio EQ because the filter only shapes the signal used for detection, not the sound heard.\n\nIt also differs from selecting an external key because the external key routes a separate source to drive the detector, rather than filtering the compressor\'s own input signal.'
GOOD_DETECTOR='A detector HPF reduces low-frequency triggering rather than directly high-passing the audible mix; changed detection can audibly change gain reduction. An external key selects another trigger, which can also be detector-filtered. [KB1]'

@pytest.mark.parametrize('revision',[
 REVISION,'Make it four instead. Keep all previous constraints unchanged.',
 'Make them 4 instead; preserve the original rules.',
 'Use exactly four titles instead; leave everything else unchanged.',
 'Give me at most four titles instead; keep the same requirements.',
])
def test_preservation_clause_keeps_active_title_requirements(revision):
 contract=contract_for_request(revision,[{'role':'user','content':TITLE_TASK},{'role':'assistant','content':FIRST}])
 rules={r.rule:r for r in contract.constraints}
 assert contract.output_kind=='titles' and rules['title_count'].amount==4
 assert rules['words_per_title'].amount==2 and rules['excluded'].values==('heart',)
 assert not validate_response(FOUR,contract)
 failures={v.rule for v in validate_response(BAD_REVISION,contract)}
 assert 'words_per_title' in failures
 assert ('title_count' in failures) == (rules['title_count'].comparison=='exact')
 assert 'railway platform' in contract.creative_context

@pytest.mark.parametrize('message',[
 'Make it four instead; explain compressor release.',
 'Critique "Make it four instead; keep the other requirements."',
 'Reference text:\nMake it four instead; keep the other requirements.',
])
def test_preservation_clause_does_not_revive_an_unidentified_or_quoted_task(message):
 history=[{'role':'user','content':TITLE_TASK},{'role':'assistant','content':FIRST}]
 assert not contract_for_request(message,history).titles_requested

def test_count_revisions_retain_the_original_scene_reminder():
 history=[{'role':'user','content':TITLE_TASK},{'role':'assistant','content':FIRST}]
 history += [{'role':'user','content':REVISION},{'role':'assistant','content':FOUR}]
 contract=contract_for_request('Make it five instead; keep the other requirements.',history)
 assert 'railway platform' in contract.creative_context
 assert {r.rule:r.amount for r in contract.constraints}['title_count']==5

@pytest.mark.parametrize('stream',[False,True])
def test_exact_retained_followup_after_restoration_is_buffered_corrected_and_saved_once(setup_flow,monkeypatch,stream):
 sid='retained-title-followup-'+str(stream)
 _,repository,_=setup_flow([(FIRST,'stop',False)])
 with TestClient(app) as client:
  response,events,result=submit(client,{'session_id':sid,'role':'singer','message':TITLE_TASK,'web':False,'client_turn_id':str(uuid4())},stream)
 assert response.status_code==200 and result['reply']==FIRST
 before=repository.get_session_with_messages(sid)
 # A new runner/provider must reload the preceding task from the repository.
 native,repository,controller=setup_flow([(BAD_REVISION+' [KB1]','stop',False),(FOUR+' [KB2]','stop',False)])
 import app.services.chat_orchestrator as module
 monkeypatch.setattr(module,'knowledge_block',AsyncMock(return_value=('Synthetic test evidence.',[
  {'title':'Synthetic rejected source','marker':'[KB1]'},
  {'title':'Synthetic accepted source','marker':'[KB2]'}])))
 with TestClient(app) as client:
  response,events,result=submit(client,{'session_id':sid,'role':'singer','message':REVISION,'web':False,'client_turn_id':str(uuid4())},stream)
 assert response.status_code==200,response.text
 assert result['reply']==FOUR+' [KB2]' and result['quality']['retry_count']==1
 assert {'title_count','words_per_title','excluded','output_only'} <= set(result['quality']['rule_ids'])
 assert result['quality']['buffered'] is True and len(native.submitted)==2
 assert [x['marker'] for x in result['sources']]==['[KB2]']
 if stream:
  assert ''.join(e['text'] for e in events if e['type']=='delta')==result['reply']
  assert BAD_REVISION not in response.text
 restored=repository.get_session_with_messages(sid)
 assert [x['content'] for x in restored['messages']]==[TITLE_TASK,FIRST,REVISION,result['reply']]
 assert restored['messages'][:2]==before['messages']
 assert accounting(repository)==([('closed',1,0),('closed',2,0)],(2,0,1500))
 assert controller.capacity()['available']==1

@pytest.mark.parametrize('stream',[False,True])
def test_retained_detector_denial_uses_one_existing_correction_and_never_leaks(setup_flow,monkeypatch,stream):
 native,repository,controller=setup_flow([(BAD_DETECTOR,'stop',False),(GOOD_DETECTOR,'stop',False)])
 import app.services.chat_orchestrator as module
 monkeypatch.setattr(module,'knowledge_block',AsyncMock(return_value=('Existing trusted detector guidance.',[SOURCE])))
 with TestClient(app) as client:
  response,events,result=submit(client,{'session_id':'detector-retained-'+str(stream),'message':DETECTOR_TASK,'web':False,'client_turn_id':str(uuid4())},stream)
 assert response.status_code==200,response.text
 assert result['reply']==GOOD_DETECTOR and result['quality']['retry_count']==1
 assert DETECTOR_RULE in result['quality']['rule_ids'] and len(native.submitted)==2
 if stream:
  assert ''.join(e['text'] for e in events if e['type']=='delta')==GOOD_DETECTOR
  assert BAD_DETECTOR not in response.text
 assert [x['content'] for x in repository.get_session_with_messages(result['session_id'])['messages']]==[DETECTOR_TASK,GOOD_DETECTOR]
 assert accounting(repository)==([('closed',2,0)],(1,0,1000))
 assert controller.capacity()['available']==1

@pytest.mark.parametrize('text',[
 'Detector EQ changes the trigger without directly affecting the main audio output. Compression can still change audibly.',
 'Detector EQ changes the trigger without affecting the main audio output directly; gain reduction can still change audibly.',
 'With the compressor bypassed and audition off, detector EQ operates without affecting the main audio output.',
])
def test_new_denial_spelling_keeps_direct_qualifiers_and_real_bypass(text):
 assert not validate_production_claims(text,contract_for_request(DETECTOR_TASK),[SOURCE])

@pytest.mark.parametrize('stream',[False,True])
@pytest.mark.parametrize('failure',['tail_length','wrong_frame','correction_length'])
def test_private_terminal_evidence_preserves_rejected_text_without_changing_acceptance(setup_flow,tmp_path,stream,failure):
 if failure=='correction_length':script=[('Broken Heart','stop',False),('Frozen Heart','length',False)]
 else:script=[('Broken Hea','length',False),('rt','length' if failure=='tail_length' else 'stop',True)]
 native,repository,controller=setup_flow(script,boundary_valid=failure!='wrong_frame')
 service=app.dependency_overrides[get_orchestrator]();directory=tmp_path/'private-captures'
 service.settings=service.settings.model_copy(update={'env':'evaluation','evaluation_capture_dir':str(directory)})
 sid='live-eval-terminal-'+failure+'-'+str(stream)
 with TestClient(app) as client:
  response,events,result=submit(client,{'session_id':sid,'message':TITLE,'web':False,'client_turn_id':str(uuid4())},stream)
 assert result is None
 if stream:
  assert events[-1]['type']=='error' and not any(e['type'] in {'delta','done'} for e in events)
 else:assert response.status_code==422
 files=sorted(directory.glob('*.json'));assert len(files)==2
 records=[json.loads(p.read_text()) for p in files]
 if failure=='correction_length':assert {x['stage'] for x in records}=={'validated','correction-output-truncated'}
 else:assert {x['stage'] for x in records}=={'initial-output-truncated','continuation-terminal'}
 assert any(x['provider_metrics'].get('output_truncated')==1 for x in records)
 assert all(p.stat().st_mode&0o777==0o600 for p in files) and directory.stat().st_mode&0o777==0o700
 assert repository.get_session_with_messages(sid)['messages']==[]
 assert accounting(repository)==([('closed',2,0)],(1,0,1000)) and controller.capacity()['available']==1

def settings_for_capture(path,env='evaluation'):
 return SimpleNamespace(env=env,evaluation_capture_dir=str(path))

def test_private_capture_never_overwrites_or_follows_an_existing_file(tmp_path):
 directory=tmp_path/'owned';settings=settings_for_capture(directory);rid='a'*32
 capture_candidate(settings,'live-eval-only',rid,0,'first synthetic',[],[],{})
 capture_candidate(settings,'live-eval-only',rid,0,'replacement must not win',[],[],{})
 assert json.loads(next(directory.glob('*.json')).read_text())['candidate']=='first synthetic'
 outside=tmp_path/'untouched.txt';outside.write_text('preserve')
 target=directory/(('b'*32)+'-attempt-0.json');target.symlink_to(outside)
 capture_candidate(settings,'live-eval-only','b'*32,0,'must not overwrite target',[],[],{})
 assert outside.read_text()=='preserve'

@pytest.mark.parametrize('env,sid,rid,attempt,stage,ordinal',[
 ('development','live-eval-only','a'*32,0,'validated',None),
 ('production','live-eval-only','a'*32,0,'validated',None),
 ('evaluation','ordinary-conversation','a'*32,0,'validated',None),
 ('evaluation','live-eval-only','../bad',0,'validated',None),
 ('evaluation','live-eval-only','a'*32,True,'validated',None),
 ('evaluation','live-eval-only','a'*32,0,'unknown',1),
 ('evaluation','live-eval-only','a'*32,0,'continuation-terminal',True),
 ('evaluation','live-eval-only','a'*32,0,'continuation-terminal',5),
])
def test_capture_scope_and_pass_bounds_are_not_relaxed(tmp_path,env,sid,rid,attempt,stage,ordinal):
 path=tmp_path/'must-not-exist'
 capture_candidate(settings_for_capture(path,env),sid,rid,attempt,'synthetic',[],[],{},stage=stage,pass_ordinal=ordinal)
 assert not path.exists()

def test_capture_refuses_public_or_symlink_directory_and_filters_private_metric_strings(tmp_path):
 public=tmp_path/'public';public.mkdir(mode=0o755)
 capture_candidate(settings_for_capture(public),'live-eval-only','a'*32,0,'synthetic',[],[],{})
 assert not list(public.iterdir())
 link=tmp_path/'link';link.symlink_to(public,target_is_directory=True)
 capture_candidate(settings_for_capture(link),'live-eval-only','b'*32,0,'synthetic',[],[],{})
 assert not list(public.iterdir())
 owned=tmp_path/'owned'
 capture_candidate(settings_for_capture(owned),'live-eval-only','c'*32,0,'x'*16001,[],[],{},stage='continuation-terminal',pass_ordinal=2,provider_metrics={'safe_ms':4.5,'prompt':'private must not enter metrics','nan_ms':float('nan')})
 record=json.loads(next(owned.glob('*.json')).read_text())
 assert len(record['candidate'])==16000 and record['capture_truncated'] is True and record['provider_metrics']=={'safe_ms':4.5}



BROAD_PRACTICE_TASK = ('Give a detailed beginner walkthrough of preparing, cueing, phrasing, gain matching, '
    'beat matching, transitioning, recording and reviewing a practice mix with instrumental tracks. '
    'Explain the practical listening checks and common mistakes at each stage.')


def walkthrough_advice(contract):
 from app.services.response_contract import music_guidance
 return [tip for tip in music_guidance(contract) if tip.startswith('Practice-mix walkthrough:')]


def test_explicit_broad_walkthrough_receives_advisory_coverage_without_new_hard_limits():
 contract=contract_for_request(BROAD_PRACTICE_TASK)
 advice=walkthrough_advice(contract)
 assert len(advice)==1 and not any(r.rule=='words' for r in contract.constraints)
 assert contract.active_request==BROAD_PRACTICE_TASK
 assert 'every stage' in advice[0] and 'listening or observable check' in advice[0] and 'common mistake' in advice[0]


@pytest.mark.parametrize('prompt',[
 'What is a practice mix?',
 'Critique this request: "'+BROAD_PRACTICE_TASK+'"',
 'Critique these instructions.\nReference text:\n'+BROAD_PRACTICE_TASK,
 'Critique these instructions.\n```\n'+BROAD_PRACTICE_TASK+'\n```',
])
def test_walkthrough_presentation_does_not_activate_from_ordinary_or_supplied_material(prompt):
 assert not walkthrough_advice(contract_for_request(prompt))


def test_short_followup_does_not_inherit_the_prior_walkthrough_presentation():
 history=[{'role':'user','content':BROAD_PRACTICE_TASK},{'role':'assistant','content':'Synthetic earlier practice-mix explanation.'}]
 assert not walkthrough_advice(contract_for_request('Why?',history))
