"""Disposable local HTTP diagnosis. Credentials stay outside the project."""
from pathlib import Path
import httpx,json,time,uuid,re
CREDS=Path('/Users/utkarshrv/.codex/local-evaluations/website-sso-2026-10-11/credentials.json')
credentials=json.loads(CREDS.read_text());events=[]

def record(name,response,started,expected):
 row={'name':name,'status':response.status_code,'ms':round((time.monotonic()-started)*1000,1),'expected':expected,'passed':response.status_code in expected}
 events.append(row);return response

def request(client,name,method,path,expected=(200,),**kw):
 headers={'Origin':'http://localhost:3000','x-roro-csrf':client.cookies.get('roro_csrf','')};headers.update(kw.pop('headers',{}))
 started=time.monotonic();r=client.request(method,path,headers=headers,**kw);record(name,r,started,list(expected));return r

clients={label:httpx.Client(base_url='http://localhost:3000',timeout=150) for label in ['A','B']}
for label,c in clients.items():
 request(c,'website-signin-'+label,'POST','/api/auth/signin',json={'email':credentials[label]['email'],'password':credentials[label]['password']})
 request(c,'sso-without-DJ-cookie-'+label,'GET','/api/dj-bot/api/v1/auth/me')
a,b=clients.values();sid='ssodiag-'+str(uuid.uuid4());turn=str(uuid.uuid4())
payload={'session_id':sid,'client_turn_id':turn,'role':'musician','message':'Spell Eb minor triad.'}
r=request(a,'accepted-nonstream-calculation','POST','/api/dj-bot/api/v1/chat',json=payload)
if r.status_code==200:
 events[-1].update(reply=r.json()['reply'],quality=r.json().get('quality'),performance=r.json().get('performance'))
 request(a,'accepted-replay','POST','/api/dj-bot/api/v1/chat',json=payload)
 request(a,'owned-history-restoration','GET','/api/dj-bot/api/v1/sessions/'+sid)
 for method,path,data in [('GET','/api/dj-bot/api/v1/sessions/'+sid,None),('DELETE','/api/dj-bot/api/v1/sessions/'+sid,None),('POST','/api/dj-bot/api/v1/chat',payload),('POST','/api/dj-bot/api/v1/chat/stream',payload)]:
  request(b,'foreign-conversation-'+method+'-'+path.rsplit('/',1)[-1],method,path,expected=(404,),**({'json':data} if data else {}))
 request(a,'missing-CSRF','POST','/api/dj-bot/api/v1/chat',expected=(403,),json=payload,headers={'x-roro-csrf':''})
 request(a,'cross-origin','POST','/api/dj-bot/api/v1/chat',expected=(403,),json=payload,headers={'Origin':'https://evil.invalid'})
 stream=request(a,'accepted-NDJSON-calculation','POST','/api/dj-bot/api/v1/chat/stream',json={**payload,'session_id':'ssodiag-'+str(uuid.uuid4()),'client_turn_id':str(uuid.uuid4())})
 if stream.status_code==200:
  frames=[json.loads(line) for line in stream.text.splitlines()];events[-1]['event_types']=[f['type'] for f in frames];events[-1]['done_count']=sum(f['type']=='done' for f in frames)
 # One actual constrained base-model generation, no external source requests.
 model=request(a,'base-model-three-titles','POST','/api/dj-bot/api/v1/chat/stream',json={'session_id':'ssodiag-'+str(uuid.uuid4()),'client_turn_id':str(uuid.uuid4()),'role':'singer','message':'Give exactly three titles, each two words. Titles only. Theme: an abandoned train station at sunrise.'})
 if model.status_code==200:
  frames=[json.loads(line) for line in model.text.splitlines()];events[-1]['event_types']=[f['type'] for f in frames]
  done=next((f for f in frames if f['type']=='done'),None);events[-1]['accepted']=bool(done)
  if done:events[-1]['response']=done
 # Valid synthetic owned upload, strict foreign references, corrupted file.
 import numpy as np,soundfile as sf,io
 tone=io.BytesIO();sf.write(tone,.2*np.sin(2*np.pi*100*np.arange(16000)/8000),8000,format='WAV');data=tone.getvalue()
 audio=request(a,'owned-synthetic-audio-upload','POST','/api/dj-bot/api/v1/audio/analyze',files={'file':('ssodiag-tone.wav',data,'audio/wav')})
 if audio.status_code==200:
  evidence=audio.json();analysis_id=evidence.get('analysis_id');events[-1]['has_owned_id']=bool(analysis_id);events[-1]['has_measurements']=bool(evidence.get('measurements'))
  if analysis_id:
   request(b,'foreign-audio-read','GET','/api/dj-bot/api/v1/audio/analyses/'+analysis_id,expected=(404,))
   request(b,'foreign-audio-revoke','DELETE','/api/dj-bot/api/v1/audio/analyses/'+analysis_id,expected=(404,))
   request(b,'foreign-audio-chat-before-stream','POST','/api/dj-bot/api/v1/chat/stream',expected=(404,),json={**payload,'session_id':'ssodiag-'+str(uuid.uuid4()),'audio_analysis_id':analysis_id})
 request(a,'corrupt-audio-refused','POST','/api/dj-bot/api/v1/audio/analyze',expected=(422,),files={'file':('ssodiag-corrupt.mp3',b'invalid decoder input','audio/mpeg')})
# Guest page and permissions inventory, synthetic visitor only.
guest=httpx.Client(base_url='http://localhost:3000',follow_redirects=False,timeout=30)
for path in ['/','/explore','/beats','/lyrics','/services','/events','/feed','/blog','/publishing','/search','/about','/impressum','/datenschutz','/agb','/widerruf','/signin','/signup','/forgot-password','/app/settings','/app/library','/app/messages','/app/orders','/app/tracks/new','/admin']:
 request(guest,'guest-page-'+path,'GET',path,expected=(200,) if not path.startswith(('/app','/admin')) else (200,302,303,307))
request(guest,'guest-copilot-denied','GET','/api/dj-bot/api/v1/sessions',expected=(401,))
# Website logout revokes a copied old cookie server-side.
old=httpx.Client(base_url='http://localhost:3000',cookies=dict(b.cookies),timeout=30)
request(b,'website-logout','POST','/api/auth/signout',expected=(204,))
request(old,'copied-old-cookie-denied-after-logout','GET','/api/dj-bot/api/v1/auth/me',expected=(401,))
# Reset request is non-enumerating; actual reset proof is collected separately.
request(guest,'existing-test-reset-request','POST','/api/auth/request-password-reset',expected=(202,),json={'email':credentials['B']['email']})
request(guest,'unknown-reset-request','POST','/api/auth/request-password-reset',expected=(202,),json={'email':'ssodiag-unknown@test.invalid'})
Path('evaluation/website-sso-live-http-2026-10-11.json').write_text(json.dumps({'events':events,'test_accounts_only':True,'credentials_not_recorded':True,'session_id':sid},indent=2))
print(json.dumps({'checks':len(events),'status_failures':[r for r in events if not r['passed']]}))
