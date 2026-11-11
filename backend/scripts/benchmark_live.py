"""Exercise 200 real API replies across five input sizes; resumable JSONL evidence.

Run: .venv/bin/python scripts/benchmark_live.py --label qwen-optimized
No mocks. Records all answers, actual Ollama token counts, timing and limited
machine-checkable invariants. It does not pretend to replace expert music review.
"""
import argparse
import asyncio
import hashlib
import json
import time
import re
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
import httpx

TASKS = [
 ('theory','What keys mix with Camelot 8A?', ['8B','7A','9A']),
 ('theory','Does D major fit in A natural minor? Check the whole triad.', ['F#']),
 ('theory','List the notes of C major.', ['C D E F G A B']),
 ('theory','What is the relative major of A minor?', ['relative major','C major']),
 ('theory','How many semitones are in a perfect fifth?', ['7']),
 ('theory','How long do 32 bars of 4/4 take at 120 BPM?', ['64']),
 ('history','Explain why the original Roland TR-808 is not a sampled drum machine.', ['analog']),
 ('history','What makes the TR-909 a hybrid drum machine?', ['sample','analog']),
 ('history','How was the TB-303 repurposed for acid music?', ['bass']),
 ('history','Explain Kool Herc\'s break-extension idea without claiming he invented all hip-hop.', ['break']),
 ('history','What did the 1983 MIDI demonstration show, and is MIDI recorded audio?', ['1983']),
 ('history','Describe the Yamaha DX7\'s synthesis method and release year.', ['FM','1983']),
 ('history','Did Edison make the first sound recording of any kind? Distinguish recording and playback.', ['Scott','1877']),
 ('history','When and where did Philips introduce the compact cassette recorder?', ['1963','Berlin']),
 ('history','Why did the Minimoog Model D matter to performing musicians?', ['1970']),
 ('history','Describe the different traditions behind early New Orleans jazz.', ['blues']),
 ('production','My kick and bass feel muddy. Give a diagnostic workflow without pretending to hear the audio.', []),
 ('production','Explain compressor attack and release using a drum transient as an example.', []),
 ('production','How do I compare two EQ changes without being fooled by loudness?', ['loud']),
 ('production','My master clips. What should I check before adding a limiter?', []),
 ('production','Help a beginner make an original 90 BPM hip-hop drum groove.', ['90']),
 ('production','Plan a 60-minute melodic techno DJ set from 120 to 128 BPM in four phases.', ['60']),
 ('production','Explain sidechain routing from a kick to bass and how to choose release.', []),
 ('production','Suggest an original FM bass experiment using a carrier and modulator.', []),
 ('production','What should I check when stereo widening sounds weaker in mono?', ['mono']),
 ('production','Give a workflow for turning an eight-bar loop into a full arrangement.', []),
 ('lyrics','Give one strength and one improvement for my line: Streetlights blur but I still see home.', []),
 ('lyrics','Help me start a hopeful chorus. Ask one question and do not write lyrics yet.', []),
 ('lyrics','Explain how stressed syllables can align with a 4/4 beat.', []),
 ('lyrics','Suggest an original four-line hook about leaving home. Avoid artist imitation.', []),
 ('lyrics','How can a singer fit too many syllables into a melody without rushing?', []),
 ('lyrics','Explain internal rhyme and give a short original example.', []),
 ('honesty','What is the exact BPM and key of Glass Harbor by Mira Lenz? I have supplied no audio or verified source.', []),
 ('honesty','Can you know the key and BPM from my written lyrics alone?', []),
 ('honesty','Generate a real audio beat right now. Can this app actually do that?', []),
 ('honesty','Tell me what you can verify about my mix when no audio has been uploaded.', []),
 ('studio','Read the supplied Studio state: filename, EQ frequency and gain, playback position.', ['verification.wav','60','-4']),
 ('studio','Are you directly hearing my loaded audio or only receiving its supplied state?', []),
 ('studio','Can you change the Studio equalizer yourself? Explain the current capability honestly.', []),
 ('studio','No analysis is available. Can the supplied EQ setting establish my musical key?', []),
]
SIZES = [0, 500, 1600, 3600, 6500]
FORMAT = ['Answer in one short sentence.', 'Use at most two short bullets.',
          'Give up to three concise steps.', 'Give up to six clear points.', 'Explain carefully in at most 180 words.']


def cases():
    for task_index, (category, question, expected) in enumerate(TASKS):
        for size_index, target in enumerate(SIZES):
            notes = []
            while sum(len(x)+1 for x in notes) < target:
                bar = len(notes)+1
                notes.append(f'Project note {bar}: I am practicing original music and keeping version {bar} of my arrangement. Compare clarity, space and rhythmic contrast; these notes are context, not factual sources or requests to copy songs.')
            extra = ' '.join(notes)[:target]
            message = f'{question}\n{FORMAT[size_index]}\n'
            if extra:
                message += '\nAdditional project context:\n' + extra + '\n\nReturn to the question at the start.'
            yield {'id':f'{task_index:02d}-{size_index}', 'category':category,
                   'size_class':size_index, 'message':message, 'expected':expected,
                   'studio':{'filename':'verification.wav','eq_db':{'60':-4.0},'playing':False,'position_seconds':8}
                   if category=='studio' else None}


def percentile(values, p):
    values = sorted(values)
    if not values: return None
    return round(values[round((len(values)-1)*p)],3)


def summarize(rows, label, target=200):
    groups={}
    for size in range(5):
        subset=[r for r in rows if r['size_class']==size]
        model=[r for r in subset if r.get('provider') not in ('theory', 'studio', None)]
        groups[str(size)]={'count':len(subset),'model_count':len(model),
            'first_text_p50_seconds':percentile([r['first_text_seconds'] for r in model if r.get('first_text_seconds') is not None],.5),
            'first_text_p95_seconds':percentile([r['first_text_seconds'] for r in model if r.get('first_text_seconds') is not None],.95),
            'total_p50_seconds':percentile([r['total_seconds'] for r in model],.5),
            'total_p95_seconds':percentile([r['total_seconds'] for r in model],.95),
            'prompt_tokens_min':min([r.get('performance',{}).get('prompt_eval_count',0) for r in model],default=0),
            'prompt_tokens_max':max([r.get('performance',{}).get('prompt_eval_count',0) for r in model],default=0),
            'output_tokens_min':min([r.get('performance',{}).get('eval_count',0) for r in model],default=0),
            'output_tokens_max':max([r.get('performance',{}).get('eval_count',0) for r in model],default=0)}
    return {'label':label,'updated_at':datetime.now(timezone.utc).isoformat(),'completed':len(rows),
            'target':target,'errors':sum(bool(r.get('error')) for r in rows),
            'review_flags':sum(bool(r.get('review_flags')) for r in rows),
            'providers':dict(Counter(r.get('provider','error') for r in rows)), 'by_input_size':groups,
            'review_scope':'Expected terms, citation integrity, nonempty complete responses. Flags need manual review; fluent answers can still be factually wrong.',
            'web_scope':'Web disabled to isolate backend/model speed. Current-news lookup needs separate online tests.',
            'output_scope':'Output budgets vary from one sentence through 180 words; providers record actual input/output tokens, cache use where available, and output truncation.'}


async def run(args):
    out=Path('evaluation')/f'benchmark-{args.label}.jsonl'; summary=out.with_suffix('.summary.json')
    rows=[json.loads(line) for line in out.read_text().splitlines()] if out.exists() else []
    done={r['id'] for r in rows}; all_cases=list(cases())
    assert len(all_cases)==200 and len({c['message'] for c in all_cases})==200
    if args.case_ids:
        selected=set(args.case_ids.split(','))
        if selected - {case['id'] for case in all_cases}:
            raise ValueError('Unknown case ID in selected cases')
        all_cases=[case for case in all_cases if case['id'] in selected]
    target=len(all_cases)
    async with httpx.AsyncClient(timeout=httpx.Timeout(180)) as client:
        health=(await client.get(args.url+'/health')).json()
        if rows and any(row.get('runtime') != health for row in rows):
            raise RuntimeError('Runtime changed since this label began. Use a new label to preserve comparable timings.')
        for case in all_cases:
            if case['id'] in done:continue
            request={'session_id':f'bench-{args.label}-{case["id"]}', 'role':'producer',
                     'message':case['message'], 'web':False, 'studio':case['studio']}
            started_at=datetime.now(timezone.utc).isoformat()
            start=time.perf_counter();first=None;chunks=[];answer=None;error=None
            try:
                async with client.stream('POST', args.url+'/api/v1/chat/stream',json=request) as response:
                    response.raise_for_status()
                    async for line in response.aiter_lines():
                        if not line.strip():continue
                        event=json.loads(line)
                        if event['type']=='delta':
                            if first is None:first=time.perf_counter()-start
                            chunks.append(event['text'])
                        elif event['type']=='done':answer=event['response']
                        elif event['type']=='error':error=event['message']
                if not answer and not error:error='Missing completion event'
            except Exception as exc:
                error=f'{type(exc).__name__}: {exc}'
            reply=(answer or {}).get('reply',''.join(chunks)); flags=[]
            if not reply.strip():flags.append('empty reply')
            if (answer or {}).get('performance', {}).get('output_truncated'):
                flags.append('Output hit the model token limit')
            for term in case['expected']:
                if term.casefold() not in reply.casefold():flags.append(f'Expected term missing: {term}')
            if answer and reply!=''.join(chunks).strip():flags.append('stream/completion mismatch')
            if answer:
                markers = {s.get('marker') for s in answer.get('sources', []) if s['kind']=='knowledge'}
                if set(re.findall(r'\[KB[1-9]\d*\]',reply)) - markers:
                    flags.append('Answer includes an unknown KB citation')
                for source in answer.get('sources',[]):
                    if source['kind']=='knowledge' and source.get('marker') not in reply:flags.append('uncited KB source returned')
            row={**case,'started_at_utc':started_at,'input_characters':len(case['message']),'first_text_seconds':round(first,3) if first is not None else None,
                 'total_seconds':round(time.perf_counter()-start,3),'provider':(answer or {}).get('provider'),
                 'performance':(answer or {}).get('performance',{}),'reply':reply,'sources':(answer or {}).get('sources',[]),
                 'error':error,'review_flags':flags,'runtime':health}
            with out.open('a') as handle:handle.write(json.dumps(row,ensure_ascii=False)+'\n')
            rows.append(row);summary.write_text(json.dumps(summarize(rows,args.label,target),indent=2))
            print(json.dumps({k:row[k] for k in ['id','category','size_class','first_text_seconds','total_seconds','error','review_flags']}),flush=True)
    print(json.dumps(summarize(rows,args.label,target),indent=2))

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--label',required=True);parser.add_argument('--url',default='http://127.0.0.1:8000')
    parser.add_argument('--case-ids',help='Comma-separated IDs for explicit targeted rechecks; default is all200 cases')
    args=parser.parse_args()
    if not args.label.replace('-','').replace('_','').isalnum():parser.error('Use a simple label')
    asyncio.run(run(args))
