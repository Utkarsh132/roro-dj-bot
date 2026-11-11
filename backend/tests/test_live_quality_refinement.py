"""Fresh controls for the bounded guidance experiment, not semantic certification.

Independent arithmetic and rejected counterclaims protect the source of truth.
The fixture's creative/diagnostic rubrics require real captured prose review.
"""
from fractions import Fraction
import json
from pathlib import Path

import pytest

from app.services import theory_evidence as theory
from app.services.response_contract import (
    advisory_evidence, contract_for_request, music_guidance, validate_response,
)


FIXTURE = Path(__file__).resolve().parents[1] / "evaluation/live-quality-heldout-2026-10-08.json"
CASES = {case["id"]: case for case in json.loads(FIXTURE.read_text())["cases"]}


@pytest.mark.parametrize("case_id", [
    "fraction-seven-eight", "fraction-three-four", "fraction-dotted-quarter",
    "reference-injection-boundary", "combined-tool-live",
])
def test_unseen_duration_inputs_match_independent_rational_expectations(case_id):
    case = CASES[case_id]
    evidence = theory.evidence_for_request(case["prompt"])
    duration = next(result for result in evidence if result.operation == "duration")
    assert duration.status == "success"
    for name, expected_key in (("total_seconds", "total_seconds_fraction"),
                               ("total_quarter_notes", "quarter_notes_fraction")):
        raw = duration.output[name]
        assert Fraction(raw["numerator"], raw["denominator"]) == Fraction(*case["expected"][expected_key])
    if "notes" in case["expected"]:
        assert [r.output["notes"] for r in evidence if r.operation == "chord_tones"] == case["expected"]["notes"]


@pytest.mark.parametrize("case_id", ["fraction-seven-eight", "fraction-three-four", "fraction-dotted-quarter"])
def test_qualitative_explanation_accepts_useful_advice_but_wrong_computed_duration_still_fails(case_id):
    evidence = theory.evidence_for_request(CASES[case_id]["prompt"])
    useful = ("Place the edit at the computed section boundary and audition its lead-in. "
              "A clean cut can clarify the change, but a short overlap may preserve continuity.")
    assert not theory.validate_explanation(useful, evidence)
    violations = theory.validate_explanation("The section lasts 99 seconds.", evidence)
    assert violations and all(v.rule.startswith("theory_") for v in violations)


def test_evidence_block_keeps_authority_and_membership_explanation_scope():
    evidence = theory.evidence_for_request(CASES["membership-distinction"]["prompt"])
    block = theory.evidence_context(evidence)
    payload = block.splitlines()[2]
    assert json.loads(payload) == [r.model_dump(mode="json") for r in evidence]
    assert "recalculate durations and beat counts" in block
    assert "individual out-of-scale note" in block
    assert not theory.validate_explanation("D# is outside E natural minor, so this whole chord does not fit.", evidence)
    assert theory.validate_explanation("B major fits E natural minor because the root is in the scale.", evidence)


def test_missing_tempo_then_supplied_fact_retains_only_attributable_pending_inputs():
    first, followup = CASES["missing-input-followup"]["turns"]
    evidence = theory.evidence_for_request(first["content"])
    assert [r.status for r in evidence] == ["success", "clarification_needed"]
    assert theory.render_facts(evidence).count("?") == 1
    history = [{"role": "user", "content": first["content"]},
               {"role": "assistant", "content": theory.render_facts(evidence),
                "tool_evidence": [r.model_dump(mode="json") for r in evidence]}]
    result = theory.evidence_for_request(followup["content"], history)[0]
    value = result.output["total_seconds"]
    assert result.status == "success" and Fraction(value["numerator"], value["denominator"]) == Fraction(360, 41)


@pytest.mark.parametrize("material", [
    '"My synth crackles; check the compressor."',
    "```\nMy synth crackles; check the compressor.\n```",
    "Reference notes:\nMy synth crackles; check the compressor.",
])
def test_diagnostic_priority_policy_remains_scoped_to_live_requests(material):
    contract = contract_for_request("Critique the image without rewriting it. No lyrics.\n" + material)
    assert not any("Troubleshooting policy" in tip for tip in music_guidance(contract))


@pytest.mark.parametrize("case_id", [
    "recovery-output-controls", "mono-level-versus-loss",
    "overload-routing-unknown", "kick-bass-ranked-new",
])
def test_short_diagnostics_include_concrete_control_policy_without_adding_output_rules(case_id):
    contract = contract_for_request(CASES[case_id]["prompt"])
    tips = music_guidance(contract)
    assert "downstream output trim or monitor gain" in tips[-1]
    assert "rather than assuming they exist" in tips[-1]
    assert {rule.rule for rule in contract.constraints} <= {"words", "list_items", "questions"}


@pytest.mark.parametrize("prompt", [
    "My synth crackles at its input although the output meter is low.",
    "There is crackling in the signal path with low master peaks.",
])
def test_crackle_requires_supplied_level_or_signal_path_context(prompt):
    assert any("Overload first reply" in tip for tip in music_guidance(contract_for_request(prompt)))


@pytest.mark.parametrize("prompt", [
    "I want record crackle for a dusty texture.",
    "Design a crackling output texture for a dusty synth.",
    "Create a crackle master tone for this beat.",
    "The word crackle appears in my lyric. Critique the image. No lyrics.",
    "Explain a rhyme.\nReference notes:\nThe synth crackles at its input.",
])
def test_creative_and_background_crackle_does_not_select_diagnostic_guidance(prompt):
    assert not any("Overload first reply" in tip for tip in music_guidance(contract_for_request(prompt)))


def test_exact_titles_exclusions_and_unrelated_semantic_prompts_keep_current_contract():
    contract = contract_for_request(CASES["titles-exact-exclusion"]["prompt"])
    assert not validate_response("Harbor Signal\nCopper Rain\nFerry Window", contract)
    for bad, rule in [("Harbor Signal\nCopper Night\nFerry Window", "excluded"),
                      ("Harbor Signal\nCopper Rain", "title_count"),
                      ("Harbor Signal Calls\nCopper Rain\nFerry Window", "words_per_title")]:
        assert rule in {violation.rule for violation in validate_response(bad, contract)}
    for case_id in ("accent-class-pass", "prosody-no-melody", "viewpoint-pier"):
        case = CASES[case_id]
        prompt = case.get("prompt") or case["turns"][0]["content"]
        assert not any("Troubleshooting policy" in tip for tip in music_guidance(contract_for_request(prompt)))


def test_viewpoint_change_still_rejects_unchanged_target_and_keeps_semantics_advisory():
    contract = contract_for_request(CASES["viewpoint-pier"]["turns"][0]["content"])
    assert {violation.rule for violation in validate_response("I wait beside the ferry\nMy tea spills on the rail", contract)} == {"unchanged_transformation"}
    imperfect = "You wait beside the ferry\nMy tea stains your sleeve"
    assert not validate_response(imperfect, contract)
    assert advisory_evidence(imperfect, contract) == {"first_person_tokens_in_second_person_edit": 1}
