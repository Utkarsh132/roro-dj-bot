import json
from pathlib import Path
from app.services.rag import load_chunks, top_by_keywords
from app.services.chat import build_system_prompt
from app.services.memory import Session
from app.schemas import CreativeProfile

ROOT=Path(__file__).resolve().parents[1]

def test_history_sources_and_topic_holdout():
    source=json.loads((ROOT/'training/sources/music_history_2026-10-04.json').read_text())
    assert len(source['cards'])==14
    assert all(card['url'].startswith('https://') and card['publisher'] for card in source['cards'])
    concepts={}
    for split in ['train','valid','test']:
        rows=[json.loads(line) for line in (ROOT/f'training/data_history_v5/{split}.jsonl').read_text().splitlines()]
        concepts[split]={r['concept_id'] for r in rows if r['category']=='music_history'}
    assert not concepts['train'] & concepts['valid']
    assert not concepts['train'] & concepts['test']
    assert not concepts['valid'] & concepts['test']

def test_historical_retrieval_keeps_publisher_and_url():
    hits=top_by_keywords('TR-909 hybrid analog sampled hi-hats',load_chunks())
    assert any(c.publisher=='Roland' and c.source_url and 'TR-909' in c.title for c in hits)

def test_prompt_protects_studio_and_uses_only_selected_genres():
    session=Session(profile=CreativeProfile(role='producer'))
    session.messages=[{'role':'user','content':'Help with a 90 BPM hip hop beat'}]
    prompt=build_system_prompt(session)
    assert 'hip hop: 80-100 BPM' in prompt
    assert 'drum and bass: 170' not in prompt
    assert 'Never claim to hear' in prompt and 'Read supplied EQ values accurately' in prompt


def test_history_does_not_hide_fresh_web_requests():
    from app.services.rag import has_sourced_topic
    from app.services.web import requires_fresh_web
    assert has_sourced_topic('When did Philips introduce the compact cassette?')
    assert not has_sourced_topic('Who is the current prime minister of Canada?')
    assert requires_fresh_web('Search for the latest Roland TR-808 software update')
    assert requires_fresh_web('What is the current price of a Yamaha DX7?')
