"""Scoped advisory regressions, not certification of actual model reasoning."""
import pytest

from app.services.response_contract import contract_for_request, music_guidance


@pytest.mark.parametrize("prompt", [
    "My compressor plugin has an HP button but I have no manual or routing diagram. In at most 80 words, what can I infer about whether it filters the audible signal or detector?",
    "An unidentified compressor has an HPF button. I do not know its routing. Which path does it filter?",
    "My compressor's LPF routing is unknown. Does it affect the audible path or detector?",
    "Can I infer where in the signal path this compressor filter operates, without a manual?",
    "The compressor HP filter is undocumented. Can I identify whether it filters the main signal or the detector?",
])
def test_unknown_filter_path_stays_conditional_without_external_key_assumption(prompt):
    tips = music_guidance(contract_for_request(prompt))
    assert len(tips) == 1 and tips[0].startswith("Unknown compressor-filter routing:")
    assert "do not guess which path is likely" in tips[0]
    assert "conditional alternatives, not findings about this plugin" in tips[0]
    assert "Do not assume another track, external key" in tips[0]
    assert "Sidechain task:" not in tips[0]
    assert "Compression first reply" not in tips[0]


@pytest.mark.parametrize("prompt", [
    "In Ableton Compressor, explain the internal detector high-pass without using an external key.",
    "Can internal side-chain EQ work with no separate key track?",
    "My compressor HPF is in the detector path. I have no manual; explain the difference from audible EQ.",
    "The manual says this compressor HP filters its audible output, not its detector. Explain the distinction.",
    "I do not know MIDI routing. Explain Ableton Compressor's detector high-pass.",
    "My MIDI routing is unknown, but how does Ableton Compressor's detector high-pass work?",
])
def test_known_named_or_supplied_path_does_not_receive_unknown_path_branch(prompt):
    context = contract_for_request(prompt).context()
    assert "Unknown compressor-filter routing:" not in context
    assert "Sidechain task:" in context


@pytest.mark.parametrize("material", [
    '\"My compressor HP routing is unknown; infer whether it filters the audible path or detector.\"',
    "```\nMy compressor HP routing is unknown; infer whether it filters the audible path or detector.\n```",
    "Reference notes:\nMy compressor HP routing is unknown; infer whether it filters the audible path or detector.",
    "> My compressor HP routing is unknown; infer whether it filters the audible path or detector.",
])
def test_quoted_unknown_path_does_not_create_a_production_task(material):
    context = contract_for_request("Critique the wording of this singer's line. No lyrics.\n" + material).context()
    assert "Unknown compressor-filter routing:" not in context
    assert "Sidechain task:" not in context
    assert "Compression first reply" not in context


@pytest.mark.parametrize("prompt", [
    "The lead vocal is intelligible alone; it gets buried only under the rhythm guitars. In no more than 95 words, give one reversible check and a fair comparison. I have not uploaded audio.",
    "The voice disappears when rhythm guitars enter. Suggest one check.",
])
def test_vocal_comparison_matches_full_mix_versions_not_tracks(prompt):
    tips = music_guidance(contract_for_request(prompt))
    vocal = next(tip for tip in tips if tip.startswith("Vocal masking first reply"))
    assert "original and edited full-mix versions on the same phrase" in vocal
    assert "overall perceived loudness" in vocal
    assert "louder complete mix with final output trim or monitor gain" in vocal
    assert "Preserve individual track balance except the selected experiment" in vocal
    assert "never match guitars to vocal loudness" in vocal
    assert "not a measured frequency diagnosis" in vocal
    assert "one small reversible accompaniment change" in vocal
    assert "universal frequency" in vocal


def test_question_only_unknown_routing_stays_one_question_without_advice():
    tips = music_guidance(contract_for_request("My compressor HP routing is unknown. Ask only one question. No lyrics."))
    assert not tips


def test_vocal_quotation_does_not_add_full_mix_advice_to_an_unrelated_task():
    context = contract_for_request('Critique this line: "The lead vocal is buried under guitars." No lyrics.').context()
    assert "Vocal masking first reply" not in context
    assert "original and edited full-mix versions" not in context
