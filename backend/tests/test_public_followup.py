import pytest
from app.services.public_followup import public_followup_query
from app.services.web_grounding import validate_web_answer
from test_live_grounding import PAGE, setup_runner, GOOD
from test_persistence_refactor import repository
from app.schemas import ChatRequest

@pytest.mark.parametrize('text,expected',[
    ('Stable release availability is unverified. [1]',False),
    ('Stable release availability is confirmed. [1]',True),
    ('Live 12.4 is a stable release, not just for DJs. [1]',True),
    ('Publication date: October 8, 2026. [1]',True),
    ('Publication date: September 24, 2026. [1]',False),
])
def test_qualified_status_and_date_labels(text,expected):
    assert bool(validate_web_answer(text,[PAGE],True)) is expected

@pytest.mark.parametrize('question',['When was that released?','What changed in that update?','Is that version stable?'])
def test_followup_uses_only_public_source_metadata(question):
    messages=[{'role':'user','content':'PRIVATE LYRICS EMAIL HOME'},
        {'role':'assistant','content':'PRIVATE ASSISTANT','sources':[{**PAGE,'kind':'web','title':'Ableton Live 12.4 beta'}]}]
    query=public_followup_query(question,messages)
    assert 'Ableton' in query and 'PRIVATE' not in query and 'fixture' not in query

@pytest.mark.parametrize('question',['Rewrite that in second person.','What is the latest Cubase version?','Explain compression.'])
def test_new_topics_do_not_inherit_live_subject(question):
    assert public_followup_query(question,[{'role':'assistant','sources':[{**PAGE,'kind':'web'}]}]) is None

def test_unfetched_or_intervening_answer_cannot_bind():
    message={'role':'assistant','sources':[{**PAGE,'kind':'web','page_status':'not_checked'}]}
    assert public_followup_query('When was that released?',[message]) is None
    message['sources'][0]['page_status']='fetched'
    assert public_followup_query('When was that released?',[message,{'role':'assistant','sources':[]}]) is None

@pytest.mark.asyncio
async def test_current_followup_retrieves_without_private_history(repository,monkeypatch):
    runner,provider,search,_=setup_runner(repository,monkeypatch,[GOOD,GOOD])
    await runner.handle_chat(ChatRequest(session_id='public-followup',message='Search current Ableton release.'))
    await runner.handle_chat(ChatRequest(session_id='public-followup',message='When was that released?'))
    assert search.await_count==2 and PAGE['title'] in search.call_args.args[0]
