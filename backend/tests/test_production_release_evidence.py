"""Release regressions for evidence selection; these do not certify model answers."""
import pytest

from app.services import rag
from app.services.response_contract import contract_for_request


@pytest.mark.asyncio
@pytest.mark.parametrize('query', [
    'Explain sidechain detector filtering versus EQ of the audible signal.',
    'Can a compressor sidechain high-pass filter work without another track?',
    'Does sidechain EQ remove bass from the main audio or change triggering?',
    'Compare internal detector EQ with an external key input on a compressor.',
    'Why might filtering lows from the compression detector reduce pumping?',
])
async def test_sidechain_filter_selects_detector_evidence_first(query):
    kb = rag.KnowledgeBase()
    kb.retrieval_mode = 'keyword'
    hits = await kb.search(query)
    assert hits and 'Sidechain detector' in hits[0].title
    assert hits[0].source_url == 'https://www.ableton.com/en/manual/live-audio-effect-reference/'
    assert 'internal' in hits[0].text and 'external' in hits[0].text
    assert 'audible path' in hits[0].text
    assert hits[0].verification_status == 'agent_verified_human_domain_review_pending'


@pytest.mark.asyncio
@pytest.mark.parametrize('query', [
    'My vocal is clear solo but guitars hide it in the mix. What should I check?',
    'The lead voice disappears only when the accompaniment enters; diagnose masking.',
    'Help a vocal competing with guitar without a universal EQ recipe.',
    'Should I cut a masked vocal or make space in its accompaniment?',
    'Compare static EQ and vocal-triggered dynamic cuts for masking by instruments.',
])
async def test_vocal_masking_selects_contextual_evidence_first(query):
    kb = rag.KnowledgeBase()
    kb.retrieval_mode = 'keyword'
    hits = await kb.search(query)
    assert hits and 'Vocal masking' in hits[0].title
    assert hits[0].publisher == 'iZotope'
    assert hits[0].retrieved_at == '2026-10-27'
    assert 'hypothesis' in hits[0].text and 'downstream output trim' in hits[0].text
    assert hits[0].verification_status == 'agent_verified_human_domain_review_pending'


@pytest.mark.asyncio
async def test_knowledge_block_keeps_source_cards_and_bounded_advice(monkeypatch):
    kb = rag.KnowledgeBase()
    kb.retrieval_mode = 'keyword'
    monkeypatch.setattr(rag, '_kb', kb)
    body, sources = await rag.knowledge_block('Explain internal sidechain detector filtering.')
    assert sources[0]['publisher'] == 'Ableton'
    assert sources[0]['marker'] == '[KB1]'
    assert sources[0]['retrieved_at'] == '2026-11-03'
    assert sources[0]['source_id'] == 'prod-sidechain-detector'
    assert 'Project-authored practice advice:' in body
    assert 'separate' in body and 'detector' in body
    assert 'Device Activator' in body and 'zero gain reduction in both compared states' in body
    assert 'independent' not in sources[0]['verification_status']


@pytest.mark.parametrize('prompt', [
    'What does the high-pass in a compressor sidechain actually filter?',
    'Can internal side-chain EQ work with no separate key track?',
    'In a compressor, explain whether detector filtering is EQ on the audible path.',
    'In Ableton Compressor, what changes when I high-pass the internal detector signal? In at most 85 words, distinguish this from putting a high-pass EQ in the main audio path and from selecting an external key.',
])
def test_detector_guidance_is_scoped_and_not_an_audible_eq_tutorial(prompt):
    context = contract_for_request(prompt).context()
    assert 'filters the internal input or selected external key' in context
    assert 'Main-path EQ filters the audio spectrum directly' in context
    assert 'external-key selection chooses the trigger source' in context
    assert 'not multiband' in context
    assert 'with active compression' in context
    assert 'by changing gain reduction' in context
    assert 'Preserve the supplied operating and monitoring state' in context
    assert 'without an unrequested troubleshooting sequence' in context
    assert 'State this indirect audible effect explicitly' not in context
    assert 'A peaking/bell filter reaches' not in context


def test_masking_guidance_uses_observation_hypothesis_and_reversible_comparison():
    context = contract_for_request('The voice disappears when rhythm guitars enter. Suggest one check.').context()
    assert 'Vocal masking first reply' in context
    assert 'not a measured frequency diagnosis' in context
    assert 'one small reversible accompaniment change' in context
    assert 'original and edited full-mix versions' in context
    assert 'final output trim' in context
    assert 'universal frequency' in context


def test_quoted_production_directions_do_not_add_guidance():
    context = contract_for_request('Critique the wording: "The vocal is masked; apply sidechain detector EQ."').context()
    assert 'Sidechain task:' not in context
    assert 'Vocal masking first reply' not in context
