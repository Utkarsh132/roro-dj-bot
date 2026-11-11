"""Accepted-turn replay through both public endpoints; isolated local DB."""
from uuid import uuid4
import json
import pytest
from fastapi.testclient import TestClient
from app.main import app, get_orchestrator
from test_persistence_refactor import repository
from test_live_grounding import setup_runner, GOOD, TASK

@pytest.mark.parametrize('first_stream,second_stream', [(False,False),(True,True),(False,True),(True,False)])
def test_accepted_turn_transport_retry_is_exactly_once(repository,monkeypatch,first_stream,second_stream,authenticate_http_repository):
    authenticate_http_repository(repository)
    runner, provider, search, save = setup_runner(repository,monkeypatch,[GOOD])
    app.dependency_overrides[get_orchestrator] = lambda: runner
    payload = dict(session_id='replay-endpoint',message=TASK,client_turn_id=str(uuid4()))
    def post(client, streaming, data):
        response = client.post('/api/v1/chat'+('/stream' if streaming else ''),json=data)
        if streaming:
            events = [json.loads(line) for line in response.text.splitlines()]
            return response, events[-1].get('response'), events
        return response,response.json(),[]
    try:
        with TestClient(app) as client:
            first,answer,_ = post(client,first_stream,payload)
            second,replay,events = post(client,second_stream,payload)
            assert first.status_code == second.status_code == 200
            assert replay['reply'] == answer['reply'] and replay['sources'] == answer['sources']
            assert replay['quality'] == answer['quality'] and replay['tool_evidence'] == answer['tool_evidence']
            assert replay['performance']['idempotency_replay'] == 1
            assert len(provider.sessions) == search.await_count == save.call_count == 1
            assert len(repository.get_session_with_messages(payload['session_id'])['messages']) == 2
            conflict,_,errors = post(client,second_stream,{**payload,'message':TASK+' Different question.'})
            if second_stream:
                assert errors[-1]['type'] == 'error' and errors[-1]['code'] == 'session_conflict'
            else:
                assert conflict.status_code == 409
            assert save.call_count == 1
    finally:
        app.dependency_overrides.clear()
