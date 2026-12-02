"""Collection structure/provenance checks, not claims of expert correctness."""
import json
from pathlib import Path

from app.services.rag import load_chunks

BACKEND = Path(__file__).resolve().parents[1]
KB = BACKEND / 'app/knowledge_base'


def test_new_workflow_chunks_have_registry_provenance():
    selected = [c for c in load_chunks() if c.source_path in {'verified_lyrics.md', 'verified_production.md', 'verified_news_snapshot.md'}]
    # Preserve every source-checked card; authored craft advice must not acquire
    # a fictitious external publisher or manufacturer-verification claim.
    factual = [c for c in selected if c.source_id != 'prod-perceived-energy']
    authored = [c for c in selected if c.source_id == 'prod-perceived-energy']
    assert len(factual) == 20 and len(authored) == 1
    assert all(c.publisher and c.source_url and c.source_url.startswith('https://') for c in factual)
    assert authored[0].source_url is None
    assert authored[0].verification_status == 'project_authored_human_domain_review_pending'
    assert authored[0].publisher == 'RORO project-authored guidance'
    assert len([c for c in load_chunks() if c.source_path == 'verified_history.md']) == 14


def test_collection_records_distinguish_source_facts_and_authored_advice():
    data = json.loads((BACKEND / 'knowledge/sources/music_workflows_2026-10-05.json').read_text())
    assert len(data['cards']) == 14
    assert 'pending' in data['review_status']
    assert all(card['facts'] and card['exercise'] and card['evidence_locator'] for card in data['cards'])
    assert all(card['use'] == 'retrieval_only' for card in data['cards'])


def test_dated_snapshot_records_publication_separately_from_retrieval():
    data = json.loads((BACKEND / 'knowledge/sources/news_snapshot_2026-10-05.json').read_text())
    assert 'not a comprehensive or latest' in data['scope']
    assert len(data['cards']) == 4
    for card in data['cards']:
        assert card['published_at'][:10] < data['snapshot_date']
        assert card['retrieved_at'][:10] == data['snapshot_date']
        assert card['publication_date_source'].startswith(('meta ', 'HTML '))
        assert card['verification_status'] == 'verified_official'
        assert 'pending' in card['review_status']


def test_evaluation_cases_are_unique_separate_and_semantically_scored():
    data = json.loads((BACKEND / 'evaluation/music_workflow_challenge_v2.json').read_text())
    cards = json.loads((BACKEND / 'knowledge/sources/music_workflows_2026-10-05.json').read_text())['cards']
    assert len(data['cases']) >= 24
    assert len({case['id'] for case in data['cases']}) == len(data['cases'])
    assert data['separation']['training_data'] is False
    assert 'Human semantic' in data['scoring']['method']
    assert {case['category'] for case in data['cases']} >= {'lyrics', 'production', 'history', 'news', 'boundary'}
    for case in data['cases']:
        prompts = [turn['content'] for turn in case['turns']] if 'turns' in case else [case['prompt']]
        assert case['rubric'] and case['role']
        assert all(prompt != card['exercise'] and prompt != card['facts'] for prompt in prompts for card in cards)
