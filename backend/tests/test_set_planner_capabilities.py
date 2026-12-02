"""Keep the fixed renderer within its represented musical/formatting scope."""
from unittest.mock import AsyncMock

import pytest

from app.config import Settings
from app.schemas import ChatRequest
from app.services.chat import build_messages
from app.services.chat_orchestrator import ChatOrchestrator
from app.services.set_planner import plan_context, plan_for_request
from test_persistence_refactor import repository


@pytest.mark.parametrize('constraint', [
    'Use three phases.', 'Use 2 sections.', 'Use a five-phase outline.',
    'Divide it into two parts.', 'Use six stages.',
    'The phase count is six.', 'Use phases named Arrival, Drive and Release.',
    'Opening: 0–6 minutes; closing: 6–18 minutes.',
    'Use 0:00–6:00 for arrival and 6:00–18:00 for a steady plateau.',
    'Keep the first six minutes sparse.',
    'Start and end quietly.', 'Use a gentle opening.', 'Instrumental only.',
    'No vocals or narration.', 'Make it vocal-free.',
    'Include a transition for each phase.', 'For every section, explain its transition.',
    'Keep energy at 3/10.',
])
def test_unrepresented_outline_does_not_become_a_fixed_plan(constraint):
    plan = plan_for_request('Plan an 18-minute house set from 124 to 128 BPM. ' + constraint)
    assert plan is None
    assert plan_context(plan) == ''


@pytest.mark.parametrize('constraint', [
    '', 'Use four phases.', 'Use a 4-phase outline.',
    'Use at most two bullets and at most 50 words.',
    'No questions or track names.',
])
def test_supported_simple_outline_keeps_the_existing_renderer(constraint):
    plan = plan_for_request('Plan an 18-minute house set from 124 to 128 BPM. ' + constraint)
    assert plan is not None
    assert len(plan['phases']) == 4
    assert plan['duration_minutes'] == 18
    assert plan['bpm_range'] == {'low': 124, 'high': 128}


@pytest.mark.parametrize('material', [
    '"Use three phases and end quietly."',
    '```\nUse three phases and end quietly.\n```',
    '> Use three phases and end quietly.',
    'Reference notes:\nUse three phases and end quietly.',
])
def test_quoted_layout_does_not_override_live_simple_plan(material):
    plan = plan_for_request('Plan an 18-minute house set from 124 to 128 BPM.\n' + material)
    assert plan is not None and len(plan['phases']) == 4


def test_unrepresented_prior_constraints_survive_duration_clarification():
    history = [{'role': 'user', 'content': 'Help me plan an instrumental house set in three phases.'},
               {'role': 'assistant', 'content': 'How long should it last?'}]
    assert plan_for_request('18 minutes.', history) is None


def test_latest_explicit_phase_count_can_replace_the_old_count():
    history = [{'role': 'user', 'content': 'Plan an 18-minute house set in three phases.'}]
    plan = plan_for_request('Make the set four phases at 126 BPM.', history)
    assert plan is not None and len(plan['phases']) == 4
    assert plan['bpm_range'] == {'low': 126, 'high': 126}


@pytest.mark.asyncio
async def test_rich_plan_reaches_model_without_incompatible_fixed_context(repository, monkeypatch):
    import app.services.chat_orchestrator as module
    monkeypatch.setattr(module, 'knowledge_block', AsyncMock(return_value=('', [])))
    task = ('Give an 18-minute instrumental house set in three phases at 126 BPM. '
            'Start and end quietly, peak in the middle, and give a transition for each phase. '
            'No questions or track names.')
    observed = []
    class Provider:
        name = 'test'
        async def complete(self, session, message):
            observed.append((session.plan_block, build_messages(session)))
            return ('0–6 min: quiet instrumental opening at 126 BPM; blend the next bass on a phrase.\n'
                    '6–12 min: instrumental peak at 126 BPM; use a short breakdown to release tension.\n'
                    '12–18 min: quiet instrumental ending at 126 BPM; thin the percussion into the final fade.')
    monkeypatch.setattr(module, 'get_provider', lambda _: Provider())
    result = await ChatOrchestrator(Settings(), repository).handle_chat(ChatRequest(
        session_id='rich-plan-capability', role='dj', web=False, message=task))
    assert result.provider == 'test' and len(observed) == 1
    plan, messages = observed[0]
    assert plan == ''
    assert task in messages[-1]['content']
    assert 'Structured set-plan outline generated' not in '\n'.join(m['content'] for m in messages)
    stored = repository.get_session_with_messages('rich-plan-capability')['messages']
    assert [m['content'] for m in stored] == [task, result.reply]
