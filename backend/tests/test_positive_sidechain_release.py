"""Retained R15 failures and compact guidance boundaries; not model certification."""
import pytest

from app.services.response_contract import contract_for_request, music_guidance, word_tokens
from app.services.production_claims import (
    DETECTOR_RULE, TRIGGER_BLEND_RULE, production_claim_rules, validate_production_claims,
)

SOURCE = dict(source_id='prod-sidechain-detector', kind='knowledge', publisher='Ableton',
    url='https://www.ableton.com/en/manual/live-audio-effect-reference/',
    verification_status='agent_verified_human_domain_review_pending')
M01 = ('In Ableton Compressor, what changes when I high-pass the internal detector signal? '
       'In at most 85 words, distinguish this from putting a high-pass EQ in the main audio path '
       'and from selecting an external key.')
M08 = ('In Live 12 Compressor on a drum bus, the external Sidechain input is a vocal, '
       'its sidechain Dry/Wet is 50%, and the main device Dry/Wet is 100%. '
       'Is only the vocal now triggering compression?')


def guidance(task):
    return ' '.join(music_guidance(contract_for_request(task)))


def test_detector_definition_retains_hpf_direction_and_positive_indirect_consequence():
    text = guidance(M01)
    assert text.index('by changing gain reduction') < text.index('Main-path EQ')
    assert 'with active compression' in text
    assert 'high-pass reduces low-frequency triggering' in text
    assert 'external-key selection chooses the trigger source' in text
    assert len(word_tokens(text)) <= 125
    # These unrelated conditions must not pad this simple definition prompt.
    assert 'Device Activator' not in text and 'remains zero in both' not in text
    assert 'headphones/Listen' not in text


@pytest.mark.parametrize('task,concepts', [
    ('In Ableton Compressor the device is bypassed and Listen off. What does its detector HPF change?',
     ('leaves the signal unprocessed', 'different device being bypassed')),
    ('My reverb is bypassed, but Ableton Compressor is active. Explain its detector HPF.',
     ('different device being bypassed is not a no-change condition',)),
    ('In Ableton Compressor gain reduction remains zero in both detector EQ states. Explain the result.',
     ('If gain reduction remains zero in both', 'do not infer a changed compression envelope')),
    ('In Ableton Compressor detector Listen is enabled with zero gain reduction. What do I hear?',
     ('instead of the normal compressor output, even with zero gain reduction',)),
])
def test_supplied_operating_states_keep_their_actual_exceptions(task, concepts):
    text = guidance(task)
    assert all(concept in text for concept in concepts)


@pytest.mark.parametrize('sidechain', ['0%', '50%', '100%'])
def test_named_two_control_guidance_preserves_proposition_without_forcing_no(sidechain):
    task = M08.replace('50%', sidechain)
    text = guidance(task)
    assert 'question about contribution from one about exclusivity' in text
    assert 'same proposition with consistent yes/no wording' in text
    if sidechain != '50%':
        assert TRIGGER_BLEND_RULE not in production_claim_rules(contract_for_request(task), [SOURCE])
    # A contribution question can correctly have an affirmative answer; no
    # broad yes-keyword validation is introduced by proposition guidance.
    reply = ('Yes, the vocal contributes along with the internal signal.' if sidechain == '50%'
             else 'Yes, only the vocal is triggering compression.' if sidechain == '100%'
             else 'No, the external key does not contribute at zero; the internal signal is the trigger.')
    assert not validate_production_claims(reply, contract_for_request(task), [SOURCE])


@pytest.mark.parametrize('task', [
    M08.replace('Live 12 Compressor', 'an unidentified compressor'),
    M08.replace('Live 12 Compressor', 'Ableton Live 12 hosting an unidentified third-party compressor'),
    'In Ableton Compressor the sidechain Dry/Wet is50%. Explain it.',
    'In Ableton Compressor the main Dry/Wet is100%. Explain detector EQ.',
    'Critique this quoted claim only: "' + M08 + '"',
    'Critique the source wording.\nReference notes:\n' + M08,
])
def test_special_proposition_reminder_needs_the_unquoted_named_two_control_task(task):
    assert 'same proposition with consistent yes/no wording' not in guidance(task)


@pytest.mark.parametrize('reply', [
    'The detector filter does not affect the sound heard through your speakers.',
    'The detector filter only affects the trigger signal, not the sound heard through speakers.',
    'Detector EQ has no audible effect. Changed gain reduction can still be audible.',
])
def test_retained_r15_denial_and_appended_contradiction_still_fail(reply):
    violations = validate_production_claims(reply, contract_for_request(M01), [SOURCE])
    assert [item.rule for item in violations] == [DETECTOR_RULE]
    assert 'Rewrite or qualify the rejected inaudibility sentence itself' in violations[0].expected
    assert reply not in violations[0].describe()


@pytest.mark.parametrize('reply', [
    'Detector EQ does not directly alter the main audio spectrum; changed gain reduction can still be audible.',
    'With the compressor bypassed and Listen off, detector EQ has no audible effect.',
    'With zero gain reduction in both EQ states, detector EQ does not change what you hear.',
    'It is wrong to say detector EQ has no audible effect.',
    'The analyzer display does not affect what you hear.',
    'At100% sidechain Dry/Wet, only the vocal triggers compression; at50%, both sources contribute.',
])
def test_valid_direct_path_qualifiers_conditions_other_subjects_and_endpoints_remain_allowed(reply):
    assert not validate_production_claims(reply, contract_for_request(M08), [SOURCE])


def test_creative_title_contract_remains_outside_hard_production_claims():
    task = 'Give two original two-word song titles about sidechain detector EQ. Titles only.'
    assert production_claim_rules(contract_for_request(task), [SOURCE]) == ()
