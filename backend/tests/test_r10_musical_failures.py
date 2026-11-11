"""Retained real-model failures; pure guards/guidance are not musical certification."""
import pytest

from app.services.production_claims import (
    DETECTOR_RULE, TRIGGER_BLEND_RULE, production_claim_rules, validate_production_claims,
)
from app.services.response_contract import contract_for_request, music_guidance, repair_context, Violation
from test_production_claims import SOURCE

TASK = ('In Live 12 Compressor on a drum bus, the external Sidechain input is a vocal, '
        'its sidechain Dry/Wet is 50%, and the main device Dry/Wet is 100%. '
        'Is only the vocal now triggering compression?')


@pytest.mark.parametrize('reply', [
    'The detector EQ shapes triggering. The audible path remains unaffected by this detector filtering.',
    'Detector filtering does not change the audible path.',
    'Yes, only the vocal is triggering compression due to the external sidechain input.',
    'The compressor is triggered exclusively by the external key.',
    'The vocal is the sole trigger.',
])
def test_observed_and_equivalent_unsupported_assertions_are_rejected(reply):
    errors = validate_production_claims(reply, contract_for_request(TASK), [SOURCE])
    expected = DETECTOR_RULE if 'audible path' in reply else TRIGGER_BLEND_RULE
    assert [v.rule for v in errors] == [expected]
    assert reply not in errors[0].actual


@pytest.mark.parametrize('reply', [
    'Both internal and external signals contribute to triggering; the blend law is unspecified.',
    'It is not only the vocal triggering compression; the internal signal also contributes.',
    'It is wrong to say only the vocal is triggering compression.',
    'Only the vocal is triggering compression? That conclusion is incorrect at this setting.',
    'The quoted claim "only the vocal is triggering compression" is incorrect.',
    'With Listen enabled, only the vocal is audible in the monitoring output.',
    'Detector EQ does not directly change the audible path; it can change gain reduction.',
    'With the compressor bypassed and Listen off, the audible path remains unchanged.',
    'At 100% sidechain Dry/Wet, only the vocal triggers compression; at the supplied 50%, both sources contribute.',
    'When the internal input is silent, only the vocal triggers compression; otherwise both sources contribute.',
    'With the internal signal muted, only the vocal is triggering compression.',
    'It is not true that only the vocal is triggering compression.',
    'At your 50% setting both inputs contribute. For comparison, set sidechain Dry/Wet to 100%. Only the vocal now triggers compression.',
    'Suppose the internal input is silent. Only the vocal is triggering compression in that example.',
])
def test_correct_qualifications_questions_and_other_targets_remain_allowed(reply):
    assert not validate_production_claims(reply, contract_for_request(TASK), [SOURCE])


@pytest.mark.parametrize('task', [
    TASK.replace('50%', '0%'), TASK.replace('50%', '100%'),
    TASK.replace('Live 12 Compressor', 'an unidentified compressor'),
    TASK.replace('Live 12 Compressor', 'Ableton Live 12 using an unidentified third-party compressor'),
    TASK.replace('Live 12 Compressor', 'another compressor rather than Ableton Compressor'),
    TASK + ' The sidechain Dry/Wet is 60%.',
    'Critique this quotation: "' + TASK + '"',
    'Reference notes:\n' + TASK,
    'Explain compression.\n```\n' + TASK + '\n```',
    'In Live 12 Compressor the main device Dry/Wet is 50%. Explain detector EQ.',
])
def test_blend_rule_needs_a_single_explicit_intermediate_named_control(task):
    assert TRIGGER_BLEND_RULE not in production_claim_rules(contract_for_request(task), [SOURCE])


@pytest.mark.parametrize('sources', [[], [{**SOURCE, 'publisher': 'Unknown'}],
                                     [{**SOURCE, 'source_id': 'unrelated'}]])
def test_blend_rule_requires_the_verified_manufacturer_card(sources):
    assert not production_claim_rules(contract_for_request(TASK), sources)


def test_scoped_guidance_distinguishes_the_two_controls_without_inventing_a_curve():
    guidance = ' '.join(music_guidance(contract_for_request(TASK)))
    assert 'both at an intermediate setting such as 50%' in guidance
    assert 'Main 100% does not make a 50% sidechain exclusively external' in guidance
    assert 'undocumented blend curve' in guidance


def test_audition_guidance_is_separate_from_zero_gain_reduction():
    guidance = ' '.join(music_guidance(contract_for_request(
        'In Ableton Compressor detector Listen is enabled, with zero gain reduction. What do I hear?')))
    assert 'instead of the normal compressor output, even with zero gain reduction' in guidance


def test_unknown_filter_guidance_does_not_invent_a_bypass_routing_test():
    guidance = ' '.join(music_guidance(contract_for_request(
        'My unidentified compressor has an HPF. Can its changing GR display prove the filter routing?')))
    assert "that test does not identify routing" in guidance


def test_requested_dynamic_comparison_uses_phrase_and_gap_without_requiring_upload():
    guidance = ' '.join(music_guidance(contract_for_request(
        'The vocal becomes unclear during synth chords. A static cut thinned the gaps. '
        'Without audio, propose one reversible comparison involving vocal-triggered dynamic EQ.')))
    assert 'Vocal-triggered dynamic-EQ comparison:' in guidance
    assert 'external detector if the processor supports it' in guidance
    assert 'both a vocal phrase and a gap' in guidance
    assert 'Do not add another level/EQ experiment' in guidance
    assert 'A peaking/bell filter reaches' not in guidance


@pytest.mark.parametrize('prompt', [
    'Compare static and dynamic EQ for my vocal. Definitions only, no tests or experiments.',
    'Explain a vocal-triggered dynamic EQ A/B comparison, but do not test or experiment.',
    'Compare static and dynamic EQ for my voice. No experiments.',
])
def test_definitions_or_explicit_no_experiment_request_gets_no_diagnostic_test(prompt):
    guidance = ' '.join(music_guidance(contract_for_request(prompt)))
    assert 'Vocal-triggered dynamic-EQ comparison:' not in guidance
    assert 'A peaking/bell filter reaches' not in guidance
    assert 'one reversible' not in guidance


@pytest.mark.parametrize('material', ['"{}"', '```\n{}\n```', 'Reference notes:\n{}'])
def test_quoted_dynamic_advice_does_not_change_a_critique_task(material):
    context = contract_for_request('Critique this line. No lyrics.\n' + material.format(
        'Compare vocal-triggered dynamic EQ for masking.')).context()
    assert 'Vocal-triggered dynamic-EQ comparison:' not in context


def test_ephemeral_correction_ends_with_instructions_not_the_rejected_answer():
    rejected = 'The audible path remains unaffected.'
    correction = repair_context(rejected, (Violation(DETECTOR_RULE, 'Preserve indirect audibility.', 'denial'),))
    assert correction.index(rejected) < correction.index('Focused correction:')
    assert correction.count(rejected) == 1
    assert correction.endswith('not a copy of the rejected claim.')


@pytest.mark.asyncio
async def test_retrieved_card_contains_trigger_blend_facts_before_authored_advice(monkeypatch):
    from app.services import rag
    kb = rag.KnowledgeBase()
    kb.retrieval_mode = 'keyword'
    monkeypatch.setattr(rag, '_kb', kb)
    body, sources = await rag.knowledge_block(TASK)
    assert sources[0]['source_id'] == 'prod-sidechain-detector'
    assert sources[0]['retrieved_at'] == '2026-11-03'
    assert body.index('two distinct Dry/Wet controls') < body.index('Project-authored practice advice:')
    assert 'intermediate setting uses both' in body
