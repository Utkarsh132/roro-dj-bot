#!/usr/bin/env python3
"""Explicit cleanup gate; default is read-only verification. Never print private rows."""
import argparse, hashlib, json, os, pathlib, sqlite3, subprocess, tarfile

ROOT = pathlib.Path('/Users/utkarshrv/RORO DJ copy')
BACKUP = ROOT / 'backend/.refactor-backups/implementation-20261012T184357Z'
PRIVATE = pathlib.Path('/Users/utkarshrv/.codex/local-evaluations/implementation-20261012T184357Z')
parser = argparse.ArgumentParser()
parser.add_argument('--cleanup-own-fixtures', action='store_true')
parser.add_argument('--cleanup-own-runtime-files', action='store_true', help='Remove known synthetic inputs/credentials only after DB verification; preserves performance evidence.')
parser.add_argument('--allow-website-session-revocation', action='append', default=[], help='Exact original Session ID explicitly authorized by root logout verification.')
parser.add_argument('--allow-dj-user', action='append', default=[], help='Root-reviewed fixture DJ user ID, required for DJ deletion.')
args = parser.parse_args()
baseline = json.loads((BACKUP / 'website-rows-before.json').read_text())
accounts = json.loads((PRIVATE / 'accounts.json').read_text())
ids = [account['id'] for account in accounts.values()]
emails = [account['email'].lower() for account in accounts.values()]
assert len(set(ids)) == 2 and not set(ids) & {row['id'] for row in baseline['User']}, 'Fixture identity overlaps original users.'
assert not set(emails) & {row['email'].lower() for row in baseline['User']}, 'Fixture recipient overlaps original users.'
original_asset_keys = {row['storageKey'] for row in baseline['Asset']}
marker_path = PRIVATE / 'probes/playback-template.json'
marker = json.loads(marker_path.read_text()) if marker_path.exists() else None
if marker:
    assert set(['id','key']) <= set(marker) and marker['key'] == 'implementation12-playback-only', 'Unexpected template marker.'
    assert not any(row.get('id') == marker['id'] or row.get('key') == marker['key'] for row in baseline.get('LicenceTemplate', [])), 'Refusing baseline licence template.'


# The inspected baseline and current storage are local. Never import an S3
# driver or make an external storage request during scoped cleanup.
def storage_settings(text):
    selected={}
    for line in text.splitlines():
        key,separator,value=line.partition('=')
        if separator and key in {'STORAGE_DRIVER','STORAGE_BUCKET','LOCAL_STORAGE_DIR'}:
            selected[key]=value.strip().strip('"').strip("'")
    return selected
with tarfile.open(BACKUP/'source-before.tar.gz','r:gz') as source_archive:
    before_storage=storage_settings(source_archive.extractfile('main website/.env').read().decode('utf8'))
now_storage=storage_settings((ROOT/'main website/.env').read_text())
assert before_storage == now_storage and now_storage.get('STORAGE_DRIVER') == 'local', 'Storage launch configuration changed; root review required.'
assert (ROOT/'main website'/now_storage.get('LOCAL_STORAGE_DIR','./.storage')).resolve() == (ROOT/'main website/.storage').resolve(), 'Unexpected global local storage directory.'

# Validate all cross-store identities before the first mutation.
current_db=ROOT/'backend/data/rorodj.db'
before=sqlite3.connect(f'file:{BACKUP / "dj-before.db"}?mode=ro',uri=True);before.row_factory=sqlite3.Row
current_sqlite=sqlite3.connect(current_db if args.cleanup_own_fixtures else f'file:{current_db}?mode=ro', uri=not args.cleanup_own_fixtures);current_sqlite.row_factory=sqlite3.Row
original_dj_users={row['id'] for row in before.execute('SELECT id FROM users')}
confirmed=set(args.allow_dj_user)
assert not confirmed & original_dj_users, 'Refusing original DJ users.'
mappings=current_sqlite.execute('SELECT subject,user_id FROM website_identities WHERE subject IN (?,?)',ids).fetchall()
derived={row['user_id'] for row in mappings}
assert confirmed <= derived, 'Root confirmation includes unrelated DJ identity.'
if args.cleanup_own_fixtures:
    assert confirmed == derived, 'All fixture DJ users require explicit root confirmation before cleanup.'

# SQL details/private rows stay in this process; only counts and categories are reported.
node = r'''
import 'dotenv/config'; import { Client } from 'pg'; import { readFile } from 'node:fs/promises';
const scope=JSON.parse(process.argv[2]);const url=new URL(process.env.DATABASE_URL);
if(!['127.0.0.1','localhost'].includes(url.hostname)||url.port!=='55434')throw new Error('Local database only');
const c=new Client({connectionString:url.toString()});await c.connect();
const own=(v,set)=>typeof v==='string'?set.has(v):Array.isArray(v)?v.some(x=>own(x,set)):v&&typeof v==='object'?Object.values(v).some(x=>own(x,set)):false;
try {
 const assets=(await c.query('SELECT id,"storageKey","storageBucket" FROM "Asset" WHERE "ownerId"=ANY($1::text[])',[scope.ids])).rows;
 if(assets.some(x=>scope.baselineAssetKeys.includes(x.storageKey)||x.storageBucket!==scope.storageBucket))throw new Error('Refusing baseline or unexpected-bucket storage key');
 const subjects=[...scope.ids,...scope.emails,...assets.map(x=>x.id)];
 for(const [table,field] of [['Track','producerId'],['Service','providerId'],['Post','authorId']])subjects.push(...(await c.query(`SELECT id FROM "${table}" WHERE "${field}"=ANY($1::text[])`,[scope.ids])).rows.map(x=>x.id));
 const ownRows={};for(const [table,field] of [['User','id'],['Session','userId'],['EmailToken','userId'],['Asset','ownerId'],['Track','producerId'],['Notification','userId']])ownRows[table]=(await c.query(`SELECT count(*)::int AS count FROM "${table}" WHERE "${field}"=ANY($1::text[])`,[scope.ids])).rows[0].count;
 const emailIDs=(await c.query('SELECT id FROM "EmailMessage" WHERE lower("to")=ANY($1::text[])',[scope.emails])).rows.map(x=>x.id);subjects.push(...emailIDs);
 const jobs=(await c.query('SELECT id,status,payload FROM "JobRecord"')).rows.filter(x=>own(x.payload,new Set(subjects)));
 const nullLinks=(await c.query(`SELECT child.relname AS table_name,att.attname AS column_name FROM pg_constraint con JOIN pg_class child ON con.conrelid=child.oid JOIN pg_class parent ON con.confrelid=parent.oid JOIN pg_namespace ns ON child.relnamespace=ns.oid JOIN pg_attribute att ON att.attrelid=child.oid AND att.attnum=con.conkey[1] WHERE con.contype='f' AND parent.relname='User' AND ns.nspname='public' AND con.confdeltype='n' ORDER BY child.relname,att.attname`)).rows;
 const nullableRows=[];
 for(const link of nullLinks){if(!/^[A-Za-z0-9_]+$/.test(link.table_name)||!/^[A-Za-z0-9_]+$/.test(link.column_name))throw new Error('Unexpected nullable ownership identifier');
  const found=(await c.query(`SELECT id FROM "${link.table_name}" WHERE "${link.column_name}"=ANY($1::text[])`,[scope.ids])).rows.map(x=>x.id);
  if(found.some(id=>(scope.baselineIDs[link.table_name]??[]).includes(id)))throw new Error('Refusing a baseline nullable-reference row');
  if(found.length)nullableRows.push({...link,ids:found});
 }
 const subjectAudits=(await c.query('SELECT id FROM "AuditLog" WHERE "subjectId"=ANY($1::text[])',[subjects])).rows.map(x=>x.id);
 if(subjectAudits.some(id=>(scope.baselineIDs.AuditLog??[]).includes(id)))throw new Error('Refusing baseline audit rows');

 if(scope.cleanup) {
  if(jobs.some(x=>x.status==='RUNNING'))throw new Error('Own jobs still running; root must wait or stop worker gracefully.');
  await c.query('BEGIN');
  try {
   await c.query('DELETE FROM "JobRecord" WHERE id=ANY($1::text[])',[jobs.map(x=>x.id)]);
   await c.query('DELETE FROM "SearchDocument" WHERE "entityId"=ANY($1::text[])',[subjects]);
   await c.query('DELETE FROM "EmailMessage" WHERE id=ANY($1::text[])',[emailIDs]);
   for(const link of nullableRows)await c.query(`DELETE FROM "${link.table_name}" WHERE id=ANY($1::text[])`,[link.ids]);
   await c.query('DELETE FROM "AuditLog" WHERE id=ANY($1::text[])',[subjectAudits]);
   await c.query('DELETE FROM "User" WHERE id=ANY($1::text[])',[scope.ids]);
   if(scope.template){const currentTemplate=await c.query('SELECT id,key FROM "LicenceTemplate" WHERE id=$1 OR key=$2',[scope.template.id,scope.template.key]);if(currentTemplate.rowCount){if(currentTemplate.rowCount!==1||currentTemplate.rows[0].id!==scope.template.id||currentTemplate.rows[0].key!==scope.template.key)throw new Error('Synthetic template marker changed; refusing cleanup.');await c.query('DELETE FROM "LicenceTemplate" WHERE id=$1 AND key=$2',[scope.template.id,scope.template.key]);}}
   await c.query('COMMIT');
  }catch(e){await c.query('ROLLBACK');throw e;}
 }
 const tables=(await c.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows.map(x=>x.tablename);
 const current={};for(const table of tables){if(!/^[A-Za-z0-9_]+$/.test(table))throw new Error('Unexpected table identifier');current[table]=(await c.query(`SELECT row_to_json(t) AS row FROM "${table}" t`)).rows.map(x=>x.row);}
 const leftovers={};for(const [table,field] of [['User','id'],['Session','userId'],['EmailToken','userId'],['Asset','ownerId'],['Track','producerId'],['Notification','userId']])leftovers[table]=(await c.query(`SELECT count(*)::int AS count FROM "${table}" WHERE "${field}"=ANY($1::text[])`,[scope.ids])).rows[0].count;
 leftovers.EmailMessage=(await c.query('SELECT count(*)::int AS count FROM "EmailMessage" WHERE lower("to")=ANY($1::text[])',[scope.emails])).rows[0].count;
 leftovers.JobRecord=(await c.query('SELECT payload FROM "JobRecord"')).rows.filter(x=>own(x.payload,new Set(subjects))).length;
 leftovers.synthetic_template=scope.template?(await c.query('SELECT count(*)::int AS count FROM "LicenceTemplate" WHERE id=$1 OR key=$2',[scope.template.id,scope.template.key])).rows[0].count:0;
 console.log(JSON.stringify({assets,current,leftovers,ownJobs:jobs.length,ownEmails:emailIDs.length,ownRows,nullableRows:nullableRows.map(x=>({table:x.table_name,column:x.column_name,count:x.ids.length})),subjectAudits:subjectAudits.length}));
}finally{await c.end();}
'''
result = subprocess.run(['/opt/homebrew/bin/node', '--input-type=module', '-', json.dumps({'ids':ids,'emails':emails,'cleanup':args.cleanup_own_fixtures,'template':marker,'baselineAssetKeys':sorted(original_asset_keys),'storageBucket':now_storage.get('STORAGE_BUCKET','roro-media'),'baselineIDs':{table:[row['id'] for row in rows if 'id' in row] for table,rows in baseline.items()}})], input=node, text=True, cwd=ROOT/'main website', capture_output=True)
if result.returncode:
    raise RuntimeError('Scoped local database operation failed; see protected diagnostics, no rows printed.')
data = json.loads(result.stdout)
if not args.cleanup_own_fixtures:
    manifest=PRIVATE/'scoped-cleanup-manifest.json'
    manifest.write_text(json.dumps({'website_user_ids':ids,'assets':data['assets'],'template':marker,'dj_user_ids':sorted(derived)},indent=2));manifest.chmod(0o600)
report = {'date':'2026-10-12','cleanup_executed':args.cleanup_own_fixtures,'original_website_users':len(baseline['User']), 'website':{}, 'sqlite':{},'storage':{},'scoped_cleanup':{'own_job_rows':data['ownJobs'],'own_email_rows':data['ownEmails'],'owned_rows_before_cleanup':data['ownRows'],'synthetic_template_marker_present':bool(marker),'owned_rows_after_operation':data['leftovers'],'owned_nullable_reference_rows':data['nullableRows'],'owned_subject_audit_rows':data['subjectAudits']}}

# Compare only original columns; additive lease/version fields do not count as rewrites.
def canonical(value): return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',',':'))
missing=[];changed=[];auth_activity=[];private_diffs=[]
for table, rows in baseline.items():
    current=data['current'].get(table,[])
    by_id={str(row.get('id')):row for row in current if 'id' in row}
    for old in rows:
        match=by_id.get(str(old['id'])) if 'id' in old else next((r for r in current if canonical({k:r.get(k) for k in old})==canonical(old)),None)
        if match is None: missing.append({'table':table,'identity_sha256':hashlib.sha256(canonical(old).encode()).hexdigest()});continue
        fields=[key for key,value in old.items() if canonical(match.get(key))!=canonical(value)]
        if not fields: continue
        private_diffs.append({'table':table,'id':old.get('id'),'changed_fields':fields})
        evidence={'table':table,'identity_sha256':hashlib.sha256(str(old.get('id','')).encode()).hexdigest(),'changed_fields':fields}
        if table=='User' and set(fields)<= {'lastSeenAt','lastLoginAt','updatedAt'}:auth_activity.append(evidence)
        elif table=='Session' and set(fields)<= {'lastUsedAt'}:auth_activity.append(evidence)
        elif table=='Session' and old.get('id') in args.allow_website_session_revocation and set(fields)<= {'lastUsedAt','revokedAt'}:auth_activity.append(evidence)
        else:changed.append(evidence)
private_difference_path=PRIVATE/'preservation-differences.json'
private_difference_path.write_text(json.dumps(private_diffs,indent=2));private_difference_path.chmod(0o600)
report['website']={'original_rows':sum(map(len,baseline.values())),'missing_original_rows':missing,'unrelated_original_changes':changed,'auth_activity_changes':auth_activity,'explicit_session_revocation_approvals':len(args.allow_website_session_revocation),'original_password_hashes_preserved':all(next((r for r in data['current']['User'] if r['id']==u['id']),{}).get('passwordHash')==u['passwordHash'] for u in baseline['User'])}

# Only files attributable to newly owned assets are removed, never baseline keys.
if args.cleanup_own_fixtures:
    for asset in data['assets']:
        assert asset['storageBucket'] == now_storage.get('STORAGE_BUCKET','roro-media'), 'Unexpected fixture storage bucket.'
        assert asset['storageKey'] not in original_asset_keys, 'Refusing original storage key.'
        base=(ROOT/'main website/.storage'/asset['storageBucket']).resolve()
        file=(base/asset['storageKey']).resolve();assert file.is_relative_to(base)
        file.unlink(missing_ok=True)
        meta=(ROOT/'main website/.storage/.meta'/asset['storageBucket']/(asset['storageKey']+'.json')).resolve()
        assert meta.is_relative_to((ROOT/'main website/.storage/.meta').resolve());meta.unlink(missing_ok=True)

# Baseline file names and bytes protect all original storage and mailbox content.
file_missing=[];file_changed=[];original_names=set();checked=0
with tarfile.open(BACKUP/'storage-mail-before.tar.gz','r:gz') as archive:
    for member in archive.getmembers():
        if not member.isfile():continue
        original_names.add(member.name);checked+=1
        destination=ROOT/member.name
        if not destination.is_file():file_missing.append(member.name);continue
        expected=hashlib.sha256(archive.extractfile(member).read()).hexdigest()
        if hashlib.sha256(destination.read_bytes()).hexdigest()!=expected:file_changed.append(member.name)
mail_removed=0
if args.cleanup_own_fixtures:
    own_recipients=set(emails+['owner@jobs-drill.invalid','buyer@jobs-drill.invalid'])
    for file in (ROOT/'main website/.mail').glob('*'):
        if not file.is_file() or str(file.relative_to(ROOT)) in original_names:continue
        if file.stat().st_size>2_000_000:continue
        header=file.read_text(errors='replace').split('\n\n',1)[0]
        recipient=next((line[3:].strip().lower() for line in header.splitlines() if line.lower().startswith('to:')),None)
        if recipient in own_recipients:file.unlink();mail_removed+=1
download_marker=PRIVATE/'probes/browser-download.json'
download_removed=False
if args.cleanup_own_fixtures and download_marker.exists():
    download=pathlib.Path(json.loads(download_marker.read_text())['path']).resolve()
    downloads=pathlib.Path('/Users/utkarshrv/Downloads').resolve()
    expected=PRIVATE/'synthetic-large.wav'
    assert download.is_relative_to(downloads) and download.name == 'synthetic-large.wav', 'Unexpected browser-download marker.'
    if download.exists():
        assert expected.is_file() and hashlib.sha256(download.read_bytes()).digest()==hashlib.sha256(expected.read_bytes()).digest(), 'Download bytes do not match our synthetic source.'
        download.unlink();download_removed=True
report['storage']={'original_files_checked':checked,'missing':file_missing,'changed':file_changed,'own_mail_files_removed':mail_removed,'own_browser_download_removed':download_removed}

# DJ deletion requires root confirmation of the exact derived fixture users.
if args.cleanup_own_fixtures and confirmed:
    current_sqlite.execute('PRAGMA foreign_keys=ON')
    for user_id in confirmed:
        session_ids=[row['id'] for row in current_sqlite.execute('SELECT id FROM chat_sessions WHERE owner_id=?',(user_id,))]
        for session_id in session_ids:
            current_sqlite.execute('DELETE FROM accepted_chat_turns WHERE session_id=?',(session_id,));current_sqlite.execute('DELETE FROM chat_messages WHERE session_id=?',(session_id,))
        current_sqlite.execute('DELETE FROM chat_sessions WHERE owner_id=?',(user_id,));current_sqlite.execute('DELETE FROM audio_analyses WHERE owner_id=?',(user_id,))
        current_sqlite.execute('DELETE FROM auth_sessions WHERE user_id=?',(user_id,));current_sqlite.execute('DELETE FROM website_identities WHERE user_id=?',(user_id,));current_sqlite.execute('DELETE FROM users WHERE id=?',(user_id,))
    current_sqlite.commit()
DJ_missing=[];DJ_changed=[];total=0
for table in [row[0] for row in before.execute("SELECT name FROM sqlite_master WHERE type='table'")]:
    columns=[row['name'] for row in before.execute(f'PRAGMA table_info("{table}")')];oldrows=[dict(row) for row in before.execute(f'SELECT * FROM "{table}"')];newrows=[dict(row) for row in current_sqlite.execute(f'SELECT * FROM "{table}"')];total+=len(oldrows)
    for row in oldrows:
        key='id' if 'id' in row else 'token_hash' if 'token_hash' in row else 'subject' if 'subject' in row else None
        match=next((r for r in newrows if (r.get(key)==row[key] if key else r==row)),None)
        if match is None:DJ_missing.append({'table':table});continue
        fields=[k for k in columns if canonical(match.get(k))!=canonical(row[k])]
        if fields:DJ_changed.append({'table':table,'changed_fields':fields})
dj_remaining={}
for table,column in [('users','id'),('auth_sessions','user_id'),('website_identities','user_id'),('chat_sessions','owner_id'),('audio_analyses','owner_id')]:
    dj_remaining[table]=sum(current_sqlite.execute(f'SELECT count(*) FROM "{table}" WHERE "{column}"=?',(user_id,)).fetchone()[0] for user_id in confirmed)
report['sqlite']={'original_rows':total,'missing_original_rows':DJ_missing,'changed_original_rows':DJ_changed,'fixture_derived_users':len(derived),'confirmed_users_removed':len(confirmed) if args.cleanup_own_fixtures else 0,'confirmed_fixture_refs_remaining':dj_remaining,'awaiting_root_dj_confirmation':len(derived-confirmed)}
before.close();current_sqlite.close()
report['preserved']=not(missing or changed or file_missing or file_changed or DJ_missing or DJ_changed)
runtime_removed=[]
if args.cleanup_own_runtime_files:
    assert args.cleanup_own_fixtures and report['preserved'], 'Runtime cleanup requires successful scoped DB/file verification.'
    exact_files=['accounts.json','live-state.json','capacity-fixture.json','synthetic-tone.wav','synthetic-tone.aiff','synthetic-large.wav','synthetic-phone.m4a','probes/transfer.json','probes/grant.json','probes/browser-A-session.json','probes/browser-B-session.json','probes/aiff-asset.json','probes/m4a-analysis.json','probes/browser-download.json','probes/playback-track.json','probes/playback-template.json','probes/hardened-worker.json']
    for relative in exact_files:
        target=(PRIVATE/relative).resolve();assert target.is_relative_to(PRIVATE.resolve())
        if target.is_file():target.unlink();runtime_removed.append(relative)
report['scoped_cleanup']['known_private_runtime_files_removed']=runtime_removed
report['scoped_cleanup']['storage_driver_verified']='local'
report['scoped_cleanup']['external_storage_calls']=False
report['scoped_cleanup']['performance_harness_retained']=True
output=ROOT/'backend/evaluation/implementation-scoped-cleanup-preservation-2026-10-12.json';output.write_text(json.dumps(report,indent=2));output.chmod(0o600)
print(json.dumps({'cleanup_executed':args.cleanup_own_fixtures,'preserved':report['preserved'],'auth_activity_exceptions':len(auth_activity),'report':str(output),'awaiting_root_dj_confirmation':len(derived-confirmed)}))
