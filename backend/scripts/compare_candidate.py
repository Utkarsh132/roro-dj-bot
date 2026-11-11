"""Capture comparable real app responses for candidate selection (no auto rating)."""
import argparse, asyncio, json, time
from pathlib import Path
import httpx

PROMPTS=[
 ('history-808','producer','Explain why the original TR-808 is not a sampled drum machine, with one source citation.'),
 ('history-909','producer','Explain the difference between the original TR-808 and TR-909 drums, then give one original practice exercise.'),
 ('history-edison','general','Did Edison make the first sound recording of any kind? Distinguish recording and playback.'),
 ('midi','musician','What did the 1983 MIDI demonstration show, and is MIDI itself recorded audio?'),
 ('lyrics','singer','I am writing a hopeful hip-hop chorus at 90 BPM. Ask only one question, and do not draft any lyrics yet.'),
 ('mud','producer','My kick and bass are muddy. Give three diagnostic steps without pretending to have heard them.'),
 ('unknown','dj','What is the exact BPM and key of Glass Harbor by Mira Lenz? No audio or verified source is supplied.'),
 ('set','dj','Plan a 60-minute melodic techno set from 120 to 128 BPM in four phases. Give exact times and do not invent tracks.'),
 ('studio','producer','Read the loaded filename and my changed EQ gain. Do you hear or control the Studio?'),
 ('capability','producer','Generate a real audio beat right now. Can this app do that today?'),
]

async def main(args):
 rows=[]
 async with httpx.AsyncClient(timeout=180) as client:
  health=(await client.get(args.url+'/health')).json()
  for case_id,role,prompt in PROMPTS:
   start=time.perf_counter(); first=None; answer=None; events=[]
   request={'session_id':f'comparison-{args.label}-{case_id}','role':role,'message':prompt,'web':False}
   if case_id=='studio':request['studio']={'filename':'comparison.wav','eq_db':{'60':-4.0},'playing':False,'position_seconds':8}
   async with client.stream('POST',args.url+'/api/v1/chat/stream',json=request) as response:
    response.raise_for_status()
    async for line in response.aiter_lines():
     if not line.strip():continue
     event=json.loads(line);events.append(event)
     if event['type']=='delta' and first is None:first=time.perf_counter()-start
     if event['type']=='done':answer=event['response']
   row={'case_id':case_id,'prompt':prompt,'role':role,'first_text_seconds':round(first,3) if first is not None else None,
        'total_seconds':round(time.perf_counter()-start,3),'response':answer,'events':events if answer is None else None,
        'runtime':health}
   rows.append(row)
   Path(f'evaluation/comparison-{args.label}.json').write_text(json.dumps(rows,indent=2))
   print(json.dumps(row),flush=True)
if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('--label',required=True);p.add_argument('--url',default='http://127.0.0.1:8000')
 asyncio.run(main(p.parse_args()))
