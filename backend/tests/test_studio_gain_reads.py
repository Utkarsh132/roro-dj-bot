"""A supplied EQ sign/magnitude read needs neither inference nor web search."""
import json
from unittest.mock import AsyncMock
import pytest
from fastapi.testclient import TestClient
from app.config import Settings
from app.main import app,get_orchestrator
from app.schemas import StudioContext
from app.services.chat_orchestrator import ChatOrchestrator
from app.services.studio_router import standalone_studio_request,try_studio_state

TASK='Using the supplied Studio state only, is the 60 Hz band cut or boosted, and by how much?'
@pytest.mark.parametrize('value,expected', [(-4,'-4.0 dB (a 4 dB cut'),(2.5,'+2.5 dB (a 2.5 dB boost'),(0,'+0.0 dB (flat')])
def test_sign_and_magnitude_are_exact_supplied_controls(value,expected):
 assert standalone_studio_request(TASK)
 reply=try_studio_state(TASK,StudioContext(filename='private.wav',eq_db={'60':value}))
 assert expected in reply and 'private.wav' not in reply
 assert 'unknown' not in reply and 'hear' not in reply

@pytest.mark.parametrize('task', [TASK+' Explain what it sounds like.', TASK+' Search the latest release.',
 'How should I improve the EQ if the 60 Hz band is cut?', 'Critique this: "'+TASK+'"'])
def test_other_tasks_and_quoted_material_are_not_direct_reads(task):
 assert not standalone_studio_request(task)
 assert try_studio_state(task,StudioContext(filename='synthetic.wav',eq_db={'60':-4})) is None

def test_missing_value_is_explicit_instead_of_model_guessed():
 assert try_studio_state(TASK,StudioContext(filename='synthetic.wav',eq_db={}))=='No 60 Hz EQ setting was supplied.'

@pytest.mark.parametrize('streaming',[False,True])
def test_actual_endpoints_read_supplied_controls_without_model_or_search(isolated_api_storage,monkeypatch,streaming):
 import app.services.chat_orchestrator as module
 search=AsyncMock(side_effect=AssertionError('No web lookup for supplied state'))
 monkeypatch.setattr(module,'retrieve_web',search)
 monkeypatch.setattr(module,'get_provider',lambda _:(_ for _ in ()).throw(AssertionError('No inference for supplied state')))
 runner=ChatOrchestrator(Settings(model_provider='fallback'),isolated_api_storage)
 app.dependency_overrides[get_orchestrator]=lambda:runner
 try:
  with TestClient(app) as client:
   response=client.post('/api/v1/chat'+('/stream' if streaming else ''),json={'session_id':'gain-state-fixture','message':TASK,'studio':{'filename':'synthetic.wav','eq_db':{'60':-4}},'web':True})
  assert response.status_code==200
  accepted=json.loads(response.text.splitlines()[-1])['response'] if streaming else response.json()
  assert accepted['provider']=='studio' and accepted['sources']==[]
  assert '-4.0 dB (a 4 dB cut' in accepted['reply']
  assert accepted['performance']['initial_generation_ms']==0
  search.assert_not_awaited()
  messages=isolated_api_storage.get_session_with_messages('gain-state-fixture')['messages']
  assert len(messages)==2 and messages[-1]['content']==accepted['reply']
 finally:app.dependency_overrides.pop(get_orchestrator,None)
