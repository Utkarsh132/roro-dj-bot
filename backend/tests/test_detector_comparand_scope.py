"""Exposed synthetic-answer guard regression and subject-scope boundaries."""
import pytest

from app.services.production_claims import DETECTOR_RULE, validate_production_claims
from app.services.response_contract import contract_for_request

SOURCE = dict(source_id='prod-sidechain-detector', kind='knowledge', publisher='Ableton',
    url='https://www.ableton.com/en/manual/live-audio-effect-reference/',
    verification_status='agent_verified_human_domain_review_pending')
TASK = ('In Ableton Compressor, what changes when I high-pass the internal detector signal? '
        'In at most 85 words, distinguish this from putting a high-pass EQ in the main audio path '
        'and from selecting an external key.')
PREFIX = 'High-passing the internal detector signal in Ableton Compressor reduces low-frequency content used to trigger gain reduction. '
CLAIM = 'This is distinct from main audio EQ because the filter only affects the trigger signal, not the sound heard through the main output.'
ACTUAL = (PREFIX + CLAIM + ' It differs from selecting an external key because the external key provides '
          "a separate audio source for triggering, whereas detector filtering modifies the internal signal's frequency content.")

BAD = [
    ACTUAL,
    ACTUAL + ' Changed triggering can still audibly change the gain-reduction envelope.',
    PREFIX + 'This differs from main audio EQ because this filter only affects the trigger signal, not the sound heard.',
    PREFIX + 'Unlike the main audio EQ, this filter only affects the trigger signal, not the sound heard.',
    PREFIX + 'Compared with main-path EQ, the filter only affects the trigger signal, not what you hear.',
    'With detector audition enabled and zero gain reduction, detector EQ is unlike main audio EQ because this filter only affects the trigger signal, not the sound heard.',
]
GOOD = [
    PREFIX + 'This differs from main audio EQ because the filter does not directly alter the main audio. Changed gain reduction can still be heard.',
    PREFIX + 'This differs from main audio EQ because this filter directly affects the trigger, not the sound heard. Changed gain reduction can be audible.',
    PREFIX + 'Unlike main audio EQ, the analyzer display does not change what you hear.',
    'The analyzer is unlike main audio EQ because its display does not affect the audible output.',
    'The analyzer is unlike main audio EQ because it only affects the trigger signal graph, not the sound heard.',
    PREFIX + 'This is distinct from main audio EQ because its label does not affect the audible output.',
    PREFIX + 'The main audio EQ does not affect the unrelated monitor path.',
    PREFIX + 'It is wrong to say ' + CLAIM.lower(),
    'With the compressor bypassed and Listen off, detector EQ is unlike main audio EQ because this filter only affects the trigger signal, not the sound heard.',
    'With zero gain reduction in both compared EQ states and Listen off, detector EQ is unlike main audio EQ because this filter only affects the trigger signal, not the sound heard.',
    'Critique the quoted claim: "' + ACTUAL + '"',
    '```\n' + ACTUAL + '\n```',
]


@pytest.mark.parametrize('reply', BAD)
def test_explicit_main_eq_comparison_is_not_a_new_subject_excusing_detector_denial(reply):
    failures = validate_production_claims(reply, contract_for_request(TASK), [SOURCE])
    assert [x.rule for x in failures] == [DETECTOR_RULE]
    assert failures[0].actual == 'unqualified audible-effect denial'
    assert reply not in failures[0].describe()


@pytest.mark.parametrize('reply', GOOD)
def test_direct_qualifications_other_subjects_negations_and_fixed_states_stay_allowed(reply):
    assert not validate_production_claims(reply, contract_for_request(TASK), [SOURCE])
