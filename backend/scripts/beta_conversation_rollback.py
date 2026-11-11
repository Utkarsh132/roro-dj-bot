#!/usr/bin/env python3
"""Plan by default: offline compatibility of one synthetic accepted conversation.

Never starts an API, migration, provider, listener or model. Exact disposable
identity/session IDs come from a separate protected fixture, never a CLI token.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import sqlite3
import subprocess
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[2]
TABLES = ('users', 'website_identities', 'chat_sessions', 'chat_messages', 'accepted_chat_turns')
MAX_ROWS = 200
MAX_SELECTED_BYTES = 2 * 1024 * 1024
MAX_SOURCE_BYTES = 16 * 1024 * 1024
MAX_SOURCE_FILES = 128
SAFE_ID = re.compile(r'^[A-Za-z0-9_-]{1,100}$')


def plan():
    return {'scope':'offline_synthetic_conversation_rollback_plan', 'executed':False,
        'required_inputs':['protected exact website_subject/session_id fixture', 'configured local SQLite',
            'protected prechange source-before.tar.gz', 'post-benchmark execution clearance'],
        'copies':'one website-only owner, identity mapping, beta-ready-* conversation, messages and accepted turns only',
        'excluded':['auth_sessions', 'credentials', 'other owners/conversations', 'original user data', 'audio files'],
        'network_requests':0, 'listeners':0, 'model_changed':False,
        'evidence_boundary':'offline repository compatibility; not HTTP/TLS, session revocation, inference or physical-device proof'}


def private_file(value, *, maximum, outside_repo=True):
    path = Path(value).resolve()
    if (not path.is_file() or path.stat().st_mode & 0o777 != 0o600
            or path.parent.stat().st_mode & 0o077 or path.stat().st_size > maximum
            or outside_repo and path.is_relative_to(ROOT)):
        raise ValueError('protected_file_required')
    return path


def fixture_ids(value):
    path = private_file(value, maximum=4096)
    data = json.loads(path.read_text())
    if (not isinstance(data,dict) or set(data) != {'website_subject','session_id'}
            or not isinstance(data['website_subject'],str) or not SAFE_ID.fullmatch(data['website_subject'])
            or not isinstance(data['session_id'],str) or not SAFE_ID.fullmatch(data['session_id'])
            or not data['session_id'].startswith('beta-ready-')):
        raise ValueError('exact_synthetic_fixture_required')
    return data


def configured_database():
    from dotenv import dotenv_values
    from sqlalchemy.engine import make_url
    local = ROOT/'backend/.env'
    value = os.environ.get('RORODJ_DATABASE_URL') or dotenv_values(local).get('RORODJ_DATABASE_URL') or 'sqlite:///./data/rorodj.db'
    url = make_url(value)
    if (url.drivername != 'sqlite' or url.host or url.username or url.password or url.query
            or not url.database or url.database == ':memory:' or url.database.startswith('file:')):
        raise ValueError('configured_local_sqlite_required')
    path = Path(url.database)
    path = (ROOT/'backend'/path).resolve() if not path.is_absolute() else path.resolve()
    if not path.is_relative_to(ROOT/'backend/data') or not path.is_file():
        raise ValueError('configured_local_sqlite_required')
    return path


def readonly(path):
    db = sqlite3.connect(Path(path).resolve().as_uri()+'?mode=ro',uri=True,timeout=5)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA query_only=ON')
    return db


def encoded(value):
    return json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()


def fingerprint(rows):
    return hashlib.sha256(encoded(rows)).hexdigest()


def selected_snapshot(db, ids):
    identity = db.execute('SELECT * FROM website_identities WHERE subject=?',(ids['website_subject'],)).fetchall()
    if len(identity) != 1: raise ValueError('exact_website_identity_required')
    owner = db.execute('SELECT * FROM users WHERE id=?',(identity[0]['user_id'],)).fetchall()
    if (len(owner) != 1 or owner[0]['password_hash'] != '!website-only' or owner[0]['disabled']
            or owner[0]['username'] != 'website_'+hashlib.sha256(ids['website_subject'].encode()).hexdigest()):
        raise ValueError('website_only_synthetic_owner_required')
    session = db.execute('SELECT * FROM chat_sessions WHERE id=? AND owner_id=?',
        (ids['session_id'],owner[0]['id'])).fetchall()
    if len(session) != 1: raise ValueError('exact_owned_synthetic_conversation_required')
    messages = db.execute('SELECT * FROM chat_messages WHERE session_id=? ORDER BY id LIMIT ?',
        (ids['session_id'],MAX_ROWS+1)).fetchall()
    turns = db.execute('SELECT * FROM accepted_chat_turns WHERE session_id=? ORDER BY id LIMIT ?',
        (ids['session_id'],MAX_ROWS//2+1)).fetchall()
    if not turns or len(messages) != 2*len(turns) or len(messages) > MAX_ROWS:
        raise ValueError('bounded_complete_accepted_turns_required')
    data = dict(zip(TABLES,[[dict(row) for row in selected] for selected in [owner,identity,session,messages,turns]]))
    if len(encoded(data)) > MAX_SELECTED_BYTES: raise ValueError('synthetic_conversation_byte_budget')
    for index,turn in enumerate(data['accepted_chat_turns']):
        response = json.loads(turn['response_data'])
        user,assistant = data['chat_messages'][2*index:2*index+2]
        if (user['role'] != 'user' or assistant['role'] != 'assistant'
                or response.get('session_id') != ids['session_id'] or response.get('reply') != assistant['content']):
            raise ValueError('accepted_history_alignment_required')
        for key in ['sources','tool_evidence','audio_evidence','components']:
            if response.get(key,[]) != json.loads(assistant[key] or '[]'):
                raise ValueError('accepted_metadata_alignment_required')
    if response.get('profile') != json.loads(data['chat_sessions'][0]['profile']):
        raise ValueError('accepted_profile_alignment_required')
    return data


def clone_selected(source, destination, ids):
    destination = Path(destination)
    descriptor = os.open(destination,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600); os.close(descriptor)
    with readonly(source) as origin:
        origin.execute('BEGIN')
        rows = selected_snapshot(origin,ids)
        placeholders = ','.join('?' for _ in TABLES)
        tables = origin.execute(f'SELECT name,sql FROM sqlite_master WHERE type=\'table\' AND name IN ({placeholders})',TABLES).fetchall()
        if {row['name'] for row in tables} != set(TABLES): raise ValueError('expected_conversation_schema_required')
        with sqlite3.connect(destination) as isolated:
            isolated.execute('PRAGMA foreign_keys=ON')
            definitions = {row['name']:row['sql'] for row in tables}
            for name in TABLES: isolated.execute(definitions[name])
            for name,values in rows.items():
                fields = list(values[0])
                if any(not re.fullmatch('[A-Za-z_][A-Za-z0-9_]*',key) for key in fields): raise ValueError('unexpected_column')
                columns = ','.join('"'+key+'"' for key in fields)
                isolated.executemany(f'INSERT INTO "{name}" ({columns}) VALUES ({",".join("?" for _ in fields)})',
                    [[value[key] for key in fields] for value in values])
            if isolated.execute('PRAGMA foreign_key_check').fetchall(): raise ValueError('isolated_foreign_key_failure')
    return rows


def clone_manifest(path):
    with readonly(path) as db:
        names = [row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
        if set(names) != set(TABLES): raise ValueError('isolated_database_scope_mismatch')
        result = {}
        for name in names:
            rows = sorted([dict(row) for row in db.execute(f'SELECT * FROM "{name}"')],key=encoded)
            result[name] = {'rows':len(rows),'sha256':fingerprint(rows)}
        return result


def extract_old_sources(archive, directory):
    archive = private_file(archive,maximum=128*1024*1024,outside_repo=False)
    digest=hashlib.sha256();total=count=members=scanned_bytes=0
    with tarfile.open(archive,'r:gz') as source:
        for item in source:
            members += 1
            scanned_bytes += item.size
            path = PurePosixPath(item.name)
            if (members > 20000 or scanned_bytes > 512*1024*1024
                    or path.is_absolute() or '..' in path.parts or '\\' in item.name):
                raise ValueError('unsafe_source_archive')
            if not item.name.startswith('backend/app/') or path.suffix not in {'.py','.md','.json'}: continue
            if not item.isfile(): raise ValueError('source_links_or_special_files_refused')
            total += item.size; count += 1
            if total > MAX_SOURCE_BYTES or count > MAX_SOURCE_FILES: raise ValueError('old_source_extraction_budget')
            target = Path(directory)/Path(*path.parts)
            target.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
            digest.update(item.name.encode()+b'\0')
            descriptor=os.open(target,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
            with source.extractfile(item) as incoming,os.fdopen(descriptor,'wb') as outgoing:
                while chunk := incoming.read(65536): outgoing.write(chunk);digest.update(chunk)
    required = Path(directory)/'backend/app/repositories/session_repository.py'
    if not count or not required.is_file(): raise ValueError('old_repository_source_required')
    return {'files':count,'bytes':total,'selected_source_sha256':digest.hexdigest()}


def current_source_fingerprint():
    digest=hashlib.sha256();total=count=0
    for source in sorted((ROOT/'backend/app').rglob('*')):
        if not source.is_file() or source.suffix not in {'.py','.md','.json'}: continue
        total += source.stat().st_size;count += 1
        if total > MAX_SOURCE_BYTES or count > MAX_SOURCE_FILES: raise ValueError('current_source_budget')
        digest.update(str(source.relative_to(ROOT)).encode()+b'\0');digest.update(source.read_bytes())
    return {'files':count,'bytes':total,'selected_source_sha256':digest.hexdigest()}


WORKER = r'''
import json, socket, sqlite3, sys
from pathlib import Path
def blocked(*args,**kwargs): raise RuntimeError('offline_network_refused')
socket.socket.connect=blocked;socket.socket.connect_ex=blocked;socket.socket.bind=blocked;socket.socket.listen=blocked
socket.create_connection=blocked;socket.getaddrinfo=blocked
from sqlalchemy import create_engine,event
from sqlalchemy.orm import sessionmaker
from app.repositories.session_repository import SessionRepository
payload=json.loads(sys.stdin.read())
path=Path(sys.argv[1]).resolve()
engine=create_engine('sqlite:///file:'+str(path)+'?mode=ro&uri=true')
@event.listens_for(engine,'connect')
def lock(db,_record): db.execute('PRAGMA query_only=ON')
repository=SessionRepository(sessionmaker(bind=engine,expire_on_commit=False))
history=repository.get_session_with_messages(payload['session_id'])
replays=[repository.get_accepted_turn(payload['session_id'],row['client_turn_id'],row['request_fingerprint']) for row in payload['turns']]
with sqlite3.connect(path.as_uri()+'?mode=ro',uri=True) as db:
 owner=db.execute('SELECT owner_id FROM chat_sessions WHERE id=?',(payload['session_id'],)).fetchone()[0]
print(json.dumps({'history':history,'accepted_replays':replays,'owner':owner},sort_keys=True,separators=(',',':')))
engine.dispose()
'''


def repository_read(backend, database, directory, rows):
    payload={'session_id':rows['chat_sessions'][0]['id'], 'turns':[
        {key:row[key] for key in ['client_turn_id','request_fingerprint']} for row in rows['accepted_chat_turns']]}
    env={'PATH':os.defpath,'HOME':str(directory),'LANG':'C.UTF-8','TZ':'UTC',
        'PYTHONPATH':str(backend),'PYTHONNOUSERSITE':'1','PYTHONDONTWRITEBYTECODE':'1'}
    result=subprocess.run([str(ROOT/'backend/.venv/bin/python'),'-s','-c',WORKER,str(database)],
        cwd=directory,env=env,input=encoded(payload),stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=30)
    if result.returncode or len(result.stdout) > 8*1024*1024: raise RuntimeError('offline_repository_read_failed')
    return json.loads(result.stdout)


def execute(args):
    ids=fixture_ids(args.fixture)
    database=Path(args.database).resolve()
    if database != configured_database(): raise ValueError('configured_database_identity_mismatch')
    report=plan();report['scope']='offline_synthetic_conversation_rollback';report['executed']=True
    with tempfile.TemporaryDirectory(prefix='roro-conversation-rollback-') as folder:
        private=Path(folder);private.chmod(0o700)
        isolated=private/'conversation.db'
        rows=clone_selected(database,isolated,ids)
        report['old_source']=extract_old_sources(args.source_archive,private/'old')
        report['current_source']=current_source_fingerprint()
        report['dependency_boundary']='both source versions use the existing current backend virtualenv; no dependency rollback'
        before=clone_manifest(isolated)
        current=repository_read(ROOT/'backend',isolated,private,rows)
        older=repository_read(private/'old/backend',isolated,private,rows)
        if current != older: raise RuntimeError('old_repository_snapshot_mismatch')
        if clone_manifest(isolated) != before: raise RuntimeError('isolated_rows_changed_during_read')
        with readonly(database) as source:
            if selected_snapshot(source,ids) != rows: raise RuntimeError('selected_source_changed_during_rehearsal')
        report.update({'functional_pass':True,'source_opened_read_only':True,'selected_source_rows_unchanged':True,
            'isolated_rows_unchanged':True,'copied_tables':before,'snapshot_sha256':fingerprint(current),
            'accepted_turns_compared':len(older['accepted_replays']), 'messages_compared':len(older['history']['messages']),
            'profile_history_replay_sources_tool_audio_components_and_owner_equal':True,
            'auth_credentials_copied':False,'migrations_run':False,'database_rewound':False})
    report['private_fixture_directory_removed']=True
    report['recorded_at_utc']=datetime.now(timezone.utc).isoformat()
    return report


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--execute-local',action='store_true')
    for name in ['fixture','database','source-archive','output']:parser.add_argument('--'+name)
    args=parser.parse_args()
    try: report=execute(args) if args.execute_local else plan()
    except Exception as error:
        report={'scope':'offline_synthetic_conversation_rollback','executed':args.execute_local,'functional_pass':False,
            'failure_category':type(error).__name__,'private_details_omitted':True}
    text=json.dumps(report,indent=2)+'\n'
    if args.output:
        descriptor=os.open(args.output,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(descriptor,'w') as saved:saved.write(text)
    print(text,end='')
    return 0 if not args.execute_local or report.get('functional_pass') else 1


if __name__=='__main__':raise SystemExit(main())
