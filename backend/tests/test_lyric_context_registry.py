"""Held-out policy variants, separate from musical-usefulness evaluation."""
import json
from unittest.mock import AsyncMock

import pytest
from pydantic import ValidationError

from app.config import Settings
from app.schemas import ChatRequest, CreativeProfile, WebSource
from app.services.component_registry import component_enabled, contributed_components, definitions, registry_snapshot
from app.services.memory import Session
from app.services.response_contract import contract_for_request, validate_response, guided_question
from app.services.chat_orchestrator import ChatOrchestrator
from test_persistence_refactor import repository


DRAFT = 'The tram leaves my glove on the rail\nI watch its red tail shrink in rain'
REVISION = 'The tram leaves your glove on the rail\nYou watch its red tail shrink in rain'


def creative_history():
    return [
        {'role': 'user', 'content': 'Draft two original lyric lines, first person, set at a rainy tram stop. Keep the glove and red tail. Lyrics only.'},
        {'role': 'assistant', 'content': DRAFT},
        {'role': 'user', 'content': 'Revise it in second person. Keep the tram-stop scene. Lyrics only.'},
        {'role': 'assistant', 'content': REVISION},
        {'role': 'user', 'content': 'Thanks.'},
        {'role': 'assistant', 'content': 'You are welcome.'},
    ]


@pytest.mark.parametrize('task', ['Shorten it; lyrics only.', 'Revise it to sound resigned. Lyrics only.',
                                 'Make the second line shorter, keep the first line. Lyrics only.'])
def test_revision_chain_binds_latest_edit_after_acknowledgement(task):
    contract = contract_for_request(task, creative_history())
    assert contract.lyrics_requested and contract.transformation_target == REVISION
    assert 'latest accepted material' in contract.creative_context
    assert 'glove and red tail' in contract.creative_context
    assert any(v.rule == 'unchanged_transformation' for v in validate_response(REVISION, contract))


def test_direct_factual_task_ends_creative_target_chain():
    history = creative_history() + [
        {'role': 'user', 'content': 'Explain gain staging.'},
        {'role': 'assistant', 'content': 'Keep headroom.'},
    ]
    contract = contract_for_request('Revise it.', history)
    assert not contract.lyrics_requested and contract.transformation_target is None


def test_quoted_critique_does_not_draft_or_promote_commands_in_material():
    contract = contract_for_request('Critique the imagery in my lyric. No lyrics. "Draft a chorus about the tram"')
    assert not contract.lyrics_requested and contract.transformation_target is None
    assert '"task":"critique"' in contract.creative_context
    assert 'do not rewrite' in contract.creative_context
    assert not validate_response('“tram” establishes a concrete location; the action is still abstract.', contract)


def test_no_lyrics_persists_until_explicit_permitted_request():
    history = [{'role': 'user', 'content': 'No lyrics. Ask one question at a time.'}]
    assert not contract_for_request('Make it more hopeful.', history).lyrics_requested
    assert contract_for_request('Now draft exactly two original lyric lines. Lyrics only.', history).lyrics_requested


def test_context_is_bounded_and_never_changes_source():
    source = 'rain ' * 3000
    contract = contract_for_request('Revise these lyric lines in second person: "' + source + '". Lyrics only.')
    assert contract.transformation_target == source
    assert len(contract.creative_context) < 2700
    assert 'latest_edit_target' in contract.creative_context


def test_title_workflow_retains_counts_without_lyric_context():
    contract = contract_for_request('Give three original hook titles, each exactly two words. Exclude "home". Titles only.', creative_history())
    assert contract.titles_requested and not contract.lyrics_requested
    assert contract.creative_context == ''
    assert validate_response('Glove Signal\nTram Lantern\nRain Receipt', contract) == ()


def test_bounded_scene_facts_survive_provider_history_window():
    session = Session(profile=CreativeProfile(role='general'))
    original = contract_for_request('Draft two original lyric lines in second person, set at the rainy tram stop. Keep the glove and red tail.')
    assert guided_question(original, session) is None
    assert session.profile.guided_state.facts['image'] == 'the rainy tram stop'
    assert session.profile.guided_state.facts['viewpoint'] == 'second person'
    assert session.profile.guided_state.facts['preserve'] == 'the glove and red tail'
    # The durable profile carries these facts independently of the bounded
    # messages passed into generation; no invented recovered draft is supplied.
    session.messages = [{'role': 'user' if index % 2 == 0 else 'assistant', 'content': 'Thanks.'} for index in range(22)]
    assert len(session.profile.guided_state.facts) == 3
    assert all(len(value) <= 240 for value in session.profile.guided_state.facts.values())


def test_registry_only_has_real_implemented_or_preserved_components():
    data = definitions()
    ids = [row['id'] for row in data['components']]
    assert len(ids) == len(set(ids))
    assert not any('transcription' in value or 'singing' in value for value in ids)
    adapter = next(row for row in data['components'] if row['id'] == 'adapter.v5-history')
    assert not adapter['enabled'] and adapter['experimental'] and not adapter['approved_for_serving']
    assert len(adapter['adapter']['sha256']) == 64


def test_registry_readiness_does_not_invent_loaded_weights():
    snapshots = [registry_snapshot(Settings(model_provider='mlx'), provider_ready=ready) for ready in (None, True, False)]
    base = [next(row for row in snap['components'] if row['id'] == 'text.gemma.base') for snap in snapshots]
    assert [row['state']['available'] for row in base] == [False, True, False]
    assert all(row['state']['loaded'] is None for row in base)
    assert all(not row['state']['selected_for_request'] for row in base)


@pytest.mark.parametrize('unsafe', ['adapter.v5-history', '/tmp/model', '../../config', 'speech.whisper'])
def test_admin_control_cannot_enable_adapters_or_take_paths(unsafe):
    with pytest.raises(ValidationError):
        Settings(disabled_component_ids=unsafe)


def test_contributions_are_not_the_entire_registry_or_uncited_retrieval():
    session = Session(profile=CreativeProfile(role='general'))
    cards = [WebSource(title='accepted', marker='[2]', kind='web'),
             WebSource(title='CMU', marker='[KB1]', kind='knowledge', provenance={'accent': 'General American'})]
    rows = contributed_components(session, 'mlx', cards, generated=True, lyric_workflow=True)
    ids = {row['component_id'] for row in rows}
    assert ids == {'orchestration.acceptance', 'text.gemma.base', 'workflow.lyrics', 'retrieval.web'}
    assert next(row for row in rows if row['component_id'] == 'retrieval.web')['evidence_ids'] == ['[2]']
    assert not any(row['component_id'].startswith('adapter.') for row in rows)


@pytest.mark.asyncio
async def test_disabled_pronunciation_falls_back_to_existing_chat(repository, monkeypatch):
    import app.services.chat_orchestrator as module
    provider = type('Controlled', (), {'name': 'fallback', 'complete': AsyncMock(return_value='I can discuss the rhyme, but no dictionary evidence was selected.')})()
    monkeypatch.setattr(module, 'get_provider', lambda _: provider)
    monkeypatch.setattr(module, 'knowledge_block', AsyncMock(return_value=('', [])))
    lookup = AsyncMock()
    monkeypatch.setattr(module, 'evidence_for_request', lookup)
    runner = ChatOrchestrator(Settings(disabled_component_ids='pronunciation.reference'), repository)
    response = await runner.handle_chat(ChatRequest(session_id='registry-disable-pair', message='Do glow and snow rhyme?', web=False))
    assert response.pronunciation is None and provider.complete.call_count == 1 and lookup.call_count == 0
    assert not any(row.component_id == 'pronunciation.reference' for row in response.components)


@pytest.mark.asyncio
async def test_response_components_round_trip_in_accepted_replay(repository, monkeypatch):
    from uuid import uuid4
    import app.services.chat_orchestrator as module
    provider = type('Controlled', (), {'name': 'fallback', 'complete': AsyncMock(return_value='Glove Signal\nTram Lantern')})()
    monkeypatch.setattr(module, 'get_provider', lambda _: provider)
    monkeypatch.setattr(module, 'knowledge_block', AsyncMock(return_value=('', [])))
    runner = ChatOrchestrator(Settings(), repository)
    request = ChatRequest(session_id='registry-replay', message='Give two original hook titles. Titles only.', web=False, client_turn_id=uuid4())
    response = await runner.handle_chat(request)
    replay = await runner.handle_chat(request)
    assert response.components == replay.components
    assert provider.complete.call_count == 1
