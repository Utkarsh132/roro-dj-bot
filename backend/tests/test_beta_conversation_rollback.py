import hashlib
import importlib.util
import io
import json
from pathlib import Path
import sqlite3
import tarfile

import pytest

script=Path(__file__).resolve().parents[1]/'scripts/beta_conversation_rollback.py'
spec=importlib.util.spec_from_file_location('beta_conversation_rollback',script)
runner=importlib.util.module_from_spec(spec);spec.loader.exec_module(runner)
IDS={'website_subject':'synthetic-website-a','session_id':'beta-ready-offline-synthetic'}


def source_database(path):
    profile={'role':'producer','supplied_facts':['Synthetic scope only']}
    sources=[{'marker':'K1','title':'Synthetic source','url':'https://example.invalid/craft'}]
    evidence=[{'tool':'synthetic','value':6,'limitations':['synthetic only']}]
    response={'session_id':IDS['session_id'],'reply':'Synthetic accepted answer.','profile':profile,
        'sources':sources,'tool_evidence':evidence,'audio_evidence':[],'components':[],
        'performance':{'generation_ms':4.5},'quality':{'accepted':True,'retry_count':0}}
    date='2026-10-15 00:00:00.000000'
    with sqlite3.connect(path) as db:
        db.executescript('''
        CREATE TABLE users(id TEXT PRIMARY KEY,username TEXT UNIQUE,password_hash TEXT,disabled INTEGER,created_at TEXT);
        CREATE TABLE website_identities(subject TEXT PRIMARY KEY,user_id TEXT REFERENCES users(id),created_at TEXT);
        CREATE TABLE chat_sessions(id TEXT PRIMARY KEY,owner_id TEXT REFERENCES users(id),role TEXT,profile JSON,studio JSON,version INTEGER,created_at TEXT,updated_at TEXT);
        CREATE TABLE chat_messages(id INTEGER PRIMARY KEY,session_id TEXT REFERENCES chat_sessions(id),role TEXT,content TEXT,sources JSON,tool_evidence JSON,audio_evidence JSON,components JSON,created_at TEXT);
        CREATE TABLE accepted_chat_turns(id INTEGER PRIMARY KEY,session_id TEXT REFERENCES chat_sessions(id),client_turn_id TEXT,request_fingerprint TEXT,response_data JSON,created_at TEXT);
        CREATE TABLE auth_sessions(token_hash TEXT,user_id TEXT);
        ''')
        username='website_'+hashlib.sha256(IDS['website_subject'].encode()).hexdigest()
        db.execute('INSERT INTO users VALUES(?,?,?,?,?)',('synthetic-owner',username,'!website-only',0,date))
        db.execute('INSERT INTO users VALUES(?,?,?,?,?)',('unrelated-owner','unrelated','synthetic-password-must-not-copy',0,date))
        db.execute('INSERT INTO website_identities VALUES(?,?,?)',(IDS['website_subject'],'synthetic-owner',date))
        db.execute('INSERT INTO chat_sessions VALUES(?,?,?,?,?,?,?,?)',(IDS['session_id'],'synthetic-owner','producer',json.dumps(profile),None,1,date,date))
        db.execute('INSERT INTO chat_messages VALUES(?,?,?,?,?,?,?,?,?)',(1,IDS['session_id'],'user','Synthetic question.','[]','[]','[]','[]',date))
        db.execute('INSERT INTO chat_messages VALUES(?,?,?,?,?,?,?,?,?)',(2,IDS['session_id'],'assistant',response['reply'],json.dumps(sources),json.dumps(evidence),'[]','[]',date))
        db.execute('INSERT INTO accepted_chat_turns VALUES(?,?,?,?,?,?)',(1,IDS['session_id'],'00000000-0000-4000-8000-000000000001','a'*64,json.dumps(response),date))
        db.execute('INSERT INTO auth_sessions VALUES(?,?)',('synthetic-bearer-must-not-copy','synthetic-owner'))
    return response


def test_plan_never_reads_database_archive_or_starts_subprocess(monkeypatch):
    monkeypatch.setattr(runner,'readonly',lambda *a:pytest.fail('Plan must not read SQLite'))
    monkeypatch.setattr(runner.subprocess,'run',lambda *a,**k:pytest.fail('Plan must not spawn anything'))
    plan=runner.plan()
    assert plan['executed'] is False and plan['network_requests']==plan['listeners']==0
    assert 'not HTTP/TLS' in plan['evidence_boundary']


def test_fixture_requires_exact_owned_ids_outside_repo_without_any_credentials(tmp_path):
    tmp_path.chmod(0o700);fixture=tmp_path/'fixture.json'
    fixture.write_text(json.dumps(IDS));fixture.chmod(0o600)
    assert runner.fixture_ids(fixture)==IDS
    fixture.write_text(json.dumps({**IDS,'cookie':'must-not-load'}))
    with pytest.raises(ValueError):runner.fixture_ids(fixture)
    fixture.write_text(json.dumps({**IDS,'session_id':'original-conversation'}))
    with pytest.raises(ValueError):runner.fixture_ids(fixture)
    fixture.chmod(0o644)
    with pytest.raises(ValueError):runner.fixture_ids(fixture)


def test_only_exact_owner_conversation_and_full_accepted_metadata_are_copied(tmp_path):
    source=tmp_path/'source.db';source_database(source);before=source.read_bytes()
    isolated=tmp_path/'isolated.db';rows=runner.clone_selected(source,isolated,IDS)
    assert source.read_bytes()==before and isolated.stat().st_mode & 0o777==0o600
    assert set(runner.clone_manifest(isolated))==set(runner.TABLES)
    assert len(rows['users'])==len(rows['website_identities'])==len(rows['accepted_chat_turns'])==1
    assert len(rows['chat_messages'])==2
    raw=isolated.read_bytes()
    assert b'synthetic-password-must-not-copy' not in raw and b'synthetic-bearer-must-not-copy' not in raw
    assert json.loads(rows['accepted_chat_turns'][0]['response_data'])['performance']=={'generation_ms':4.5}
    with runner.readonly(isolated) as db:
        with pytest.raises(sqlite3.OperationalError):db.execute('DELETE FROM users')


@pytest.mark.parametrize('mutation',[
    "UPDATE users SET password_hash='synthetic-real-password' WHERE id='synthetic-owner'",
    "UPDATE users SET disabled=1 WHERE id='synthetic-owner'",
    "UPDATE chat_sessions SET owner_id='unrelated-owner'",
    "UPDATE chat_messages SET tool_evidence='[]' WHERE role='assistant'",
    "DELETE FROM accepted_chat_turns",
])
def test_foreign_credential_disabled_owner_or_unaccepted_history_is_refused(tmp_path,mutation):
    source=tmp_path/'source.db';source_database(source)
    with sqlite3.connect(source) as db:db.execute(mutation)
    with runner.readonly(source) as db:
        with pytest.raises(ValueError):runner.selected_snapshot(db,IDS)


def archive(path,members):
    with tarfile.open(path,'w:gz') as output:
        for name,value in members:
            item=tarfile.TarInfo(name);item.size=len(value);output.addfile(item,io.BytesIO(value))
    path.chmod(0o600)


def test_old_source_extraction_ignores_private_and_nonapp_files_and_preserves_archive(tmp_path):
    tmp_path.chmod(0o700);source=tmp_path/'source-before.tar.gz'
    archive(source,[('backend/app/repositories/session_repository.py',b'class SessionRepository: pass\n'),
        ('backend/.env',b'synthetic-secret-must-not-extract'),('backend/data/private.db',b'no-copy'),
        ('main website/private.json',b'no-copy')])
    before=source.read_bytes();target=tmp_path/'old';result=runner.extract_old_sources(source,target)
    assert result['files']==1 and source.read_bytes()==before
    assert not (target/'backend/.env').exists() and not (target/'backend/data').exists()


@pytest.mark.parametrize('name',['../escape.py','/backend/app/escape.py','backend/app/../../escape.py'])
def test_old_source_archive_traversal_is_refused(tmp_path,name):
    tmp_path.chmod(0o700);source=tmp_path/'source.tar.gz';archive(source,[(name,b'pass')])
    with pytest.raises(ValueError):runner.extract_old_sources(source,tmp_path/'old')


def test_old_source_archive_links_and_byte_budget_are_refused(tmp_path,monkeypatch):
    tmp_path.chmod(0o700);source=tmp_path/'source.tar.gz'
    with tarfile.open(source,'w:gz') as output:
        item=tarfile.TarInfo('backend/app/repositories/session_repository.py');item.type=tarfile.SYMTYPE;item.linkname='outside';output.addfile(item)
    source.chmod(0o600)
    with pytest.raises(ValueError):runner.extract_old_sources(source,tmp_path/'old')
    archive(source,[('backend/app/repositories/session_repository.py',b'pass\n')]);monkeypatch.setattr(runner,'MAX_SOURCE_BYTES',3)
    with pytest.raises(ValueError):runner.extract_old_sources(source,tmp_path/'bounded')
