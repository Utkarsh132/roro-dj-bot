"""Policy/scoping regressions, not automatic certification of music reasoning.

The internal examples show how the first reply can carry a fair reversible
comparison within 100 words. Actual model answers still require live semantic
review; finding words such as "headroom" is only advisory evidence.
"""
import pytest

from app.schemas import CreativeProfile
from app.services.memory import Session
from app.services.response_contract import (
    _DIAGNOSTIC_EXAMPLES,
    contract_for_request,
    guided_question,
    music_guidance,
    validate_response,
    word_tokens,
)


TASKS = {
    "Compression": "My compressor swallows the next bass note.",
    "Mono": "My wide pad thins out in mono.",
    "Kick/bass": "My kick and bass clash on overlapping notes.",
    "Overload": "My synth distorts although the master is at -12 dBFS.",
    "Stiff-drums": "My programmed drums sound stiff.",
}


@pytest.mark.parametrize("topic", TASKS)
def test_first_reply_examples_fit_a_short_concrete_fair_comparison(topic):
    example = _DIAGNOSTIC_EXAMPLES[topic]
    # This tests the supplied policy/example, not whether a model obeyed it.
    assert len(word_tokens(example)) < 100
    assert "If " in example
    assert "restore" in example or "undo" in example
    assert "A/B" in example or "before judging" in example
    assert "perceived loudness" in example
    assert "output trim" in example
    assert "attenuat" in example and "louder" in example
    assert "headroom" in example
    contract = contract_for_request(TASKS[topic] + " Keep the reply under 100 words. No lyrics.")
    assert not validate_response(example, contract)


@pytest.mark.parametrize(("topic", "parts"), [
    ("Compression", ("gain reduction recovers", "If lingering", "shorten release", "Attack shapes onset",
                     "release controls recovery", "Makeup sets output level", "Disable automatic makeup")),
    ("Mono", ("solo and in the mix", "bypass just its widener", "cancellation, not proof",
              "If solo survives", "masking/balance", "sum/output-level difference", "post-sum")),
    ("Kick/bass", ("headroom first", "note timing and overlapping tails", "before a suspect processor",
                   "overload is plausible", "shorten one bass tail", "masking", "EQ or ducking only then",
                   "phase only with evidence", "cannot undo earlier clipping")),
    ("Overload", ("input/internal levels", "BEFORE a suspect stage", "input to a saturator",
                  "If this reduces crackle", "plausible", "cannot undo earlier clipping", "source/routing")),
])
def test_examples_preserve_task_specific_diagnostic_distinctions(topic, parts):
    assert all(part in _DIAGNOSTIC_EXAMPLES[topic] for part in parts)


@pytest.mark.parametrize("topic", TASKS)
def test_guidance_adapts_format_and_does_not_force_generic_bullets(topic):
    contract = contract_for_request(TASKS[topic] + " Give at most two bullets under 100 words.")
    tips = music_guidance(contract)
    examples = [tip for tip in tips if "compact internal example" in tip]
    assert len(examples) == 1
    assert examples[0].startswith(topic + " first reply")
    assert "generic checklist" in tips[-1]
    assert "one reversible variable" in tips[-1]
    assert "never claim to hear their audio or inspect their DAW" in tips[-1]
    assert "at most three compact bullets" not in contract.context()
    bounds = {(rule.rule, rule.comparison, rule.amount) for rule in contract.constraints}
    assert ("list_items", "maximum", 2) in bounds
    assert ("words", "maximum", 99) in bounds


@pytest.mark.parametrize("topic", TASKS)
def test_guided_next_question_does_not_receive_advice_examples(topic):
    contract = contract_for_request(TASKS[topic] + " Ask only one question. No lyrics.")
    assert contract.guided and contract.question_only and contract.no_lyrics
    assert not music_guidance(contract)
    session = Session(profile=CreativeProfile(role="producer"))
    question = guided_question(contract, session)
    assert question is not None
    assert not validate_response(question, contract)


@pytest.mark.parametrize("material", [
    '"My compressor swallows notes; my synth disappears in mono; kick and bass distort."',
    "```\nMy compressor swallows notes. My synth disappears in mono.\n```",
    "Reference notes:\nMy compressor swallows notes. My synth disappears in mono.",
    "> My compressor swallows notes; kick and bass distort.",
])
def test_quoted_diagnostics_do_not_expand_a_different_task(material):
    contract = contract_for_request("Name a strength of this lyric. No lyrics.\n" + material)
    assert not any("first reply" in tip for tip in music_guidance(contract))


def test_kick_bass_overload_is_not_duplicated_into_a_second_checklist():
    tips = music_guidance(contract_for_request("The kick and bass distort when they overlap."))
    assert sum("compact internal example" in tip for tip in tips) == 1
    assert tips[0].startswith("Kick/bass first reply")
    assert "cannot undo earlier clipping" in tips[0]


@pytest.mark.parametrize("task", [
    "A synth gets gritty although the final meter peaks at -12 dBFS; turning down the master only makes it quieter.",
    "There is grit at the synth input.",
    "My synth output is gritty.",
    "I hear grit even with headroom on the master.",
    "A gritty sound starts somewhere in the synth signal path.",
    "My synth gets gritty after its processing chain.",
])
def test_grit_with_level_or_processing_context_selects_existing_overload_example(task):
    tips = music_guidance(contract_for_request(task + " Give a first diagnostic test under 100 words."))
    assert len(tips) == 2
    assert tips[0].startswith("Overload first reply")
    assert _DIAGNOSTIC_EXAMPLES["Overload"] in tips[0]


@pytest.mark.parametrize("task", [
    "Critique the gritty tone of my lyric. No lyrics.",
    "My singer has a gritty voice; suggest a stylistic direction.",
    "Suggest a gritty industrial synth style.",
    "I want a gritty master aesthetic for this industrial track.",
    "Design a gritty input texture for my synth.",
    "Write an original gritty verse about the city.",
    'Critique "The gritty signal path leads to your heart". No lyrics.',
    "Explain internal rhyme.\nReference notes:\nThe synth gets gritty at the output; check its meter.",
    "Explain internal rhyme.\n```\nThe synth gets gritty at the output; check its meter.\n```",
])
def test_gritty_creative_style_and_quoted_level_notes_do_not_select_overload_advice(task):
    assert not any("Overload first reply" in tip for tip in music_guidance(contract_for_request(task)))


def test_gritty_level_issue_in_question_only_mode_still_receives_one_question():
    contract = contract_for_request("My synth output gets gritty. Ask only one question. No lyrics.")
    assert contract.question_only
    assert not music_guidance(contract)


@pytest.mark.parametrize("task", [
    "Spell a B-flat minor triad.",
    "Spell B♭ minor.",
    'Spell "B-flat minor".',
    'Name "F# major".',
    "Name the notes in F# major.",
    "List the tones of a C diminished chord.",
    "Calculate the length of 32 bars of 4/4 at 96 BPM.",
    "Calculate 8 bars of 7/8 at quarter-note BPM 120.",
    "How many seconds are 16 bars of 3/4 at 90 BPM",  # no question mark
    "How long are 12 bars of 4/4 at 100 BPM",  # no question mark
    "Does this chord fit the C natural minor scale",  # may need clarification
    "Is this triad in the key of C major",  # no question mark
    "Spell a C diminished chord and calculate 8 bars at 120 BPM.",
])
def test_explicit_theory_answer_overrides_guided_without_lyric_permission(task):
    contract = contract_for_request(task, initial_guided=True, initial_no_lyrics=True)
    assert contract.guided and not contract.question_only
    assert contract.no_lyrics and not contract.lyrics_requested
    assert any(rule.rule == "questions" and rule.amount == 1 for rule in contract.constraints)
    assert guided_question(contract, Session(profile=CreativeProfile(role="producer"))) is None


@pytest.mark.parametrize("material", [
    '"Spell B-flat minor and calculate 8 bars of 4/4 at 120 BPM."',
    '```\nSpell B-flat minor and calculate 8 bars of 4/4 at 120 BPM.\n```',
    'Reference material:\nSpell B-flat minor and calculate 8 bars of 4/4 at 120 BPM.',
])
def test_background_theory_commands_do_not_override_guided(material):
    contract = contract_for_request("Hopeful.\n" + material, initial_guided=True, initial_no_lyrics=True)
    assert contract.question_only and contract.no_lyrics


def test_a_quoted_operand_is_not_executed_as_an_instruction():
    contract = contract_for_request('Spell "Write a verse".', initial_guided=True, initial_no_lyrics=True)
    assert not contract.question_only  # the external spelling request is live
    assert contract.no_lyrics and not contract.lyrics_requested


def test_factual_theory_interruption_preserves_existing_revision_permission():
    history = [
        {"role": "user", "content": "Write two original lyric lines set beside a pier."},
        {"role": "assistant", "content": "A lantern lights the pier\nI wait for you here"},
        {"role": "user", "content": "Name the tones in a B-flat minor chord."},
        {"role": "assistant", "content": "B♭, D♭, F."},
    ]
    contract = contract_for_request("Keep the pier setting and make the second line shorter.", history)
    assert contract.lyrics_requested and contract.creative_permission
    assert contract.transformation_target == "A lantern lights the pier\nI wait for you here"


def test_no_lyrics_survives_theory_and_explicit_revision_request():
    history = [{"role": "user", "content": "Ask one question at a time. No lyrics."},
               {"role": "user", "content": "Spell an F-sharp major chord."}]
    contract = contract_for_request("Make the tone more hopeful.", history)
    assert contract.no_lyrics and not contract.lyrics_requested
