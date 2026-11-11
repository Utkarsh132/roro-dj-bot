"""Small real-API follow-up, fresh-web and disconnect checks; saves raw evidence."""
import asyncio
import argparse
import json
import time
from datetime import datetime, timezone
from pathlib import Path

import httpx


async def main(label):
    root = 'http://127.0.0.1:8000'
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S')
    output = Path('evaluation') / f'live-workflows-{label or stamp}.json'
    if output.exists():
        raise RuntimeError('Use a new label to preserve previous evidence')
    rows = []
    async with httpx.AsyncClient(timeout=180) as client:
        runtime = (await client.get(root + '/health')).json()

        async def turn(name, session, message, web=False, cancel=False):
            start = time.perf_counter()
            row = {'name': name, 'message': message, 'runtime': runtime, 'events': []}
            async with client.stream('POST', root + '/api/v1/chat/stream', json={
                'session_id': session, 'role': 'singer', 'message': message, 'web': web,
            }) as response:
                response.raise_for_status()
                async for line in response.aiter_lines():
                    if not line.strip():
                        continue
                    event = json.loads(line)
                    row['events'].append(event)
                    if event['type'] == 'delta' and 'first_text_seconds' not in row:
                        row['first_text_seconds'] = round(time.perf_counter() - start, 3)
                    if cancel and event['type'] == 'delta':
                        break
            row['total_seconds'] = round(time.perf_counter() - start, 3)
            rows.append(row)
            output.write_text(json.dumps(rows, indent=2))
            print(json.dumps({'name': name, 'reply': next((e['response']['reply'] for e in row['events'] if e['type'] == 'done'), None),
                              'total_seconds': row['total_seconds']}), flush=True)

        session = 'live-memory-' + stamp
        await turn('remember', session,
                   'My new project is hopeful hip-hop at 90 BPM. Ask one question about the emotion. Do not write lyrics yet.')
        await turn('follow-up', session,
                   'Hope after a difficult goodbye. Recall my genre and tempo, then ask just one next question. Do not write lyrics.')
        for index in range(12):
            await turn(f'guided-history-{index}', session, f'My answer number {index} is hopeful.')
        stored = (await client.get(root + '/api/v1/sessions/' + session)).json()
        rows[-1]['stored_guided_profile'] = stored.get('profile')
        await turn('explicit-draft-permission', session,
                   'Now write an original two-line hook about accepting change. No extra advice.')
        plan_session = 'live-plan-' + stamp
        await turn('plan-missing-input', plan_session, 'Help me plan a DJ set. Ask one question at a time.')
        await turn('plan-followup', plan_session, '60 minutes of melodic techno, from 120 to 128 BPM. Give the full set plan.')
        await turn('fresh-web', 'live-web-' + stamp,
                   'Find one recent Ableton music-production software announcement from the official developer. '
                   'Give its publication date and direct link. If you cannot verify that it is recent, say so. Keep it concise.', web=True)
        session = 'live-cancel-' + stamp
        await turn('disconnect', session,
                   'Give a detailed original music arrangement workflow with ten sections.', cancel=True)
        stored = (await client.get(root + '/api/v1/sessions/' + session)).json()
        rows[-1]['stored_after_disconnect'] = stored
        output.write_text(json.dumps(rows, indent=2))
        print(json.dumps({'cancel_saved_messages': len(stored.get('messages', []))}), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--label')
    args = parser.parse_args()
    if args.label and not __import__('re').fullmatch(r'[a-zA-Z0-9_-]{1,60}', args.label):
        parser.error('Use a simple label')
    asyncio.run(main(args.label))
