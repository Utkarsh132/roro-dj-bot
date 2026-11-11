import pytest

from app.services.response_contract import contract_for_request, music_guidance


@pytest.mark.parametrize("prompt", [
    "How does making a compressor’s attack slower affect transients?",
    "What changes when I increase compressor release time?",
    "Explain the difference between compressor release and makeup gain.",
    "What is a compressor's threshold?",
])
def test_control_explanations_keep_facts_without_unrequested_diagnostic_examples(prompt):
    tips = music_guidance(contract_for_request(prompt))
    assert len(tips) == 1 and tips[0].startswith("Compressor explanation:")
    assert "not a fixed silent delay" in tips[0]
    assert "Release controls recovery" in tips[0]
    assert "Makeup/output gain controls level" in tips[0]
    assert "compact internal example" not in tips[0]
    assert len(tips[0]) < 600


@pytest.mark.parametrize("prompt", [
    "Explain why my compressor swallows the next note.",
    "How does release affect pumping? My compressor pumps.",
    "What changes when I increase compressor release time? Give a reversible test.",
    "What is wrong with my compressor? Its attack loses the transient.",
    "How does compressor attack work? My kick and bass clash too.",
    "How does compressor attack work? My kick has no punch.",
    "Explain the compressor release control: my bass is ducking for too long.",
    "How does compressor attack work? My mix is breathing audibly.",
    "How does compressor attack work when my kick has no punch?",
    "How does compressor release help when bass ducks for too long?",
])
def test_explanatory_wording_does_not_hide_a_real_diagnostic_request(prompt):
    tips = music_guidance(contract_for_request(prompt))
    assert any(tip.startswith("Compression first reply") for tip in tips)
    assert any("one reversible variable" in tip for tip in tips)


def test_quoted_control_question_is_not_a_live_explanation_task():
    tips = music_guidance(contract_for_request('Critique this line: "How does compressor attack work?" No lyrics.'))
    assert not any(tip.startswith("Compressor explanation:") for tip in tips)
