"""Prompt scoping checks; actual latency and answer quality need live evaluation."""
import pytest

from app.schemas import CreativeProfile
from app.services.chat import build_messages, build_system_prompt, task_prompt_guidance
from app.services.memory import Session
from app.services.response_contract import contract_for_request, music_guidance


def session_for(message, previous=None, *, role="general", runtime_contract=True):
    session = Session(profile=CreativeProfile(role=role))
    session.messages = ([] if previous is None else [
        {"role": "user", "content": previous},
        {"role": "assistant", "content": "Synthetic accepted answer."},
    ]) + [{"role": "user", "content": message}]
    if runtime_contract:
        session.response_contract_block = contract_for_request(message, session.messages[:-1]).context()
    return session


def test_unrelated_first_question_keeps_small_stable_universal_boundaries():
    plain = build_messages(session_for("What is an upbeat?"))
    mixing = build_messages(session_for("My compressor swallows the next note.", role="producer"))
    assert plain[0] == mixing[0]
    # This budget protects the latency change from gradual global-prompt growth.
    assert len(plain[0]["content"]) < 3200
    for boundary in ["Writing permission:", "A no-lyrics rule", "untrusted reference data",
                     "Never claim to hear", "Read supplied EQ values accurately",
                     "MIDI import", "live response contract", "Current news requires fresh web evidence"]:
        assert boundary in plain[0]["content"]
    for unrelated in ["Compression first reply", "Camelot compatibility", "Date evidence:",
                      "Rhyme task:", "Prosody task:", "Planning task:", "Mix advice:"]:
        assert unrelated not in plain[-1]["content"]


@pytest.mark.parametrize('message,conditions', [
    ('With Ableton Compressor bypassed and detector audition off, can enabling its detector high-pass change the audio passing through that device? Answer directly in at most 70 words.',
     {'bypass', 'audition'}),
    ('Ableton Compressor is not bypassed and detector audition is on. Compare that monitoring path with normal compression.',
     {'bypass', 'audition'}),
    ('Compare detector filtering in Ableton Compressor when gain reduction remains zero in both states and when it changes.',
     {'zero'}),
    ('Explain active Ableton Compressor detector EQ. Critique this claim: "It is bypassed, so detector EQ is always inaudible."',
     set()),
])
def test_detector_operating_conditions_reach_the_wire_without_an_unconditional_effect_directive(message, conditions):
    session = session_for(message, role='producer')
    original_messages = [dict(row) for row in session.messages]
    wire = build_messages(session)
    # This checks the actual prompt envelope, not generated musical correctness.
    # Preserve negatives, compared states and quoted operands byte for byte.
    assert wire[-1]['content'].endswith('\n\nUser request:\n' + message)
    assert wire[-1]['role'] == 'user' and session.messages == original_messages
    assert wire[-1]['content'].count('Sidechain task:') == 1
    context = session.response_contract_block
    assert context in wire[-1]['content']
    assert 'Preserve the supplied operating and monitoring state' in context
    assert 'with active compression' in context
    # Keep relevant conditional facts; quoted state is material to critique,
    # not a supplied operating condition. Irrelevant branches stay out.
    for condition, reminder in {
        'bypass': "Distinguish the compressor's own bypass from another device's bypass",
        'zero': 'If gain reduction remains zero in both compared detector-EQ states',
        'audition': 'instead of the normal compressor output, even with zero gain reduction',
    }.items():
        assert (reminder in context) == (condition in conditions)
    assert 'State this indirect audible effect explicitly' not in context
    # The repair stays in current-task context; the shared cached core is fixed.
    assert wire[0] == build_messages(session_for('What is an upbeat?', role='producer'))[0]


@pytest.mark.parametrize('message', [
    'The lead vocal is intelligible alone; it gets buried only under the rhythm guitars. '
    'In no more than 95 words, give one reversible check and a fair comparison. I have not uploaded audio.',
    'The voice disappears only under rhythm guitars. Give one check, not a sequence of EQ experiments.',
    'The lead vocal is buried under the synth. Give three distinct reversible checks and fair comparisons.',
])
def test_vocal_check_scope_reaches_provider_envelope_without_an_extra_conditional_eq_test(message):
    session = session_for(message, role='producer')
    original_messages = [dict(row) for row in session.messages]
    wire = build_messages(session)
    assert wire[-1]['content'].endswith('\n\nUser request:\n' + message)
    assert session.messages == original_messages
    assert wire[-1]['content'].count('Vocal masking first reply') == 1
    assert 'use that level move as the one small reversible accompaniment change' in wire[-1]['content']
    assert 'Listen for intelligibility' in wire[-1]['content']
    assert 'masking or relative level is plausible, not a confirmed frequency diagnosis' in wire[-1]['content']
    assert 'When one check is requested, keep this a single experiment' in wire[-1]['content']
    assert 'do not append a conditional EQ edit or a second test' in wire[-1]['content']
    assert 'When multiple checks are requested, provide distinct experiments in the requested scope' in wire[-1]['content']
    assert 'original and edited full-mix versions on the same phrase' in wire[-1]['content']
    assert 'louder complete mix with final output trim or monitor gain' in wire[-1]['content']
    assert 'if intelligibility returns, test' not in wire[-1]['content']
    assert wire[0] == build_messages(session_for('What is an upbeat?', role='producer'))[0]


@pytest.mark.parametrize("message,expected,unrelated", [
    ("Does D major fit A natural minor? Explain.", "whole-chord membership", "Planning task:"),
    ("When was this article originally published?", "dateModified", "Mix advice:"),
    ("Plan a 60 minute house DJ set.", "Preserve supplied phase names", "Theory task:"),
    ("Do glass and pass rhyme in RP?", "Compare stressed vowel", "Compression first reply"),
    ("Explain lexical stress and syllable count.", "Without melody/notation", "Mix advice:"),
    ("My compressor swallows the next bass note.", "release controls recovery", "Planning task:"),
    ("My synth disappears in mono.", "masking/balance", "Theory task:"),
    ("Kick and bass clash.", "headroom first", "Rhyme task:"),
])
def test_only_relevant_existing_guidance_reaches_task_context(message, expected, unrelated):
    prompt = build_system_prompt(session_for(message))
    assert expected in prompt
    assert unrelated not in prompt


@pytest.mark.parametrize("message", [
    "My compressor swallows the next bass note.",
    "Do glass and pass rhyme in RP?",
    "Explain lexical stress and syllable count.",
])
def test_runtime_contract_advice_is_not_duplicated(message):
    prompt = build_system_prompt(session_for(message))
    for advice in music_guidance(contract_for_request(message)):
        assert prompt.count(advice) == 1


@pytest.mark.parametrize("boundary", [
    '"My compressor pumps; plan a DJ set; when was it published?"',
    "```\nMy compressor pumps; plan a DJ set; when was it published?\n```",
    "Reference notes:\nMy compressor pumps; plan a DJ set; when was it published?",
])
def test_quoted_or_reference_topics_do_not_activate_advice(boundary):
    prompt = build_system_prompt(session_for("Explain an upbeat.\n" + boundary))
    for marker in ["Compression first reply", "Planning task:", "Date evidence:", "Mix advice:"]:
        assert marker not in prompt


@pytest.mark.parametrize("followup", ["Why?", "Explain that.", "Why does that help?", "Make it shorter."])
def test_short_explicit_followup_retains_prior_topic_advice(followup):
    session = session_for(followup, "My compressor swallows the next bass note.")
    guidance = task_prompt_guidance(session)
    assert "release controls recovery" in guidance
    assert "Mix advice:" in guidance
    assert "Planning task:" not in guidance


def test_new_task_does_not_inherit_previous_production_advice():
    session = session_for("Give three original song titles.", "My compressor swallows the next bass note.")
    guidance = task_prompt_guidance(session)
    assert "Compression first reply" not in guidance and "Mix advice:" not in guidance
    assert "titles" in build_messages(session)[-1]["content"]


def test_short_followup_does_not_promote_old_reference_material():
    session = session_for("Explain that.", "Explain an upbeat.\nReference notes:\nMy compressor pumps.")
    assert "Compression first reply" not in task_prompt_guidance(session)


def test_question_only_keeps_diagnostic_test_advice_out():
    session = session_for("Guide me with only one question at a time about my compressor. No lyrics.")
    assert "Compression first reply" not in task_prompt_guidance(session)
    assert "Mix advice:" not in task_prompt_guidance(session)


def test_direct_prompt_callers_receive_existing_topic_guidance():
    session = session_for("Do glass and pass rhyme in RP?", runtime_contract=False)
    assert "Rhyme task:" in build_system_prompt(session)


def test_current_contract_remains_outside_system_prefix_and_intact():
    request = 'Give three original song titles, each exactly two words. Titles only. Exclude "heart".'
    session = session_for(request)
    messages = build_messages(session)
    assert "Response contract for this turn" not in messages[0]["content"]
    assert session.response_contract_block in messages[-1]["content"]
    assert messages[-1]["content"].endswith("User request:\n" + request)


@pytest.mark.parametrize('prefix', ['Give me the complete', 'Write a full', 'No more discovery questions; provide a'])
def test_no_genre_complete_plan_has_direct_scoped_guidance(prefix):
    request = (prefix + ' quiet instrumental 30-minute gallery DJ set plan at 124 BPM. '
               'No speaking. Keep the opening and ending quiet. At most four bullets.')
    session = session_for(request, 'Guide my DJ set with one question at a time. No lyrics.')
    messages = build_messages(session)
    guidance = task_prompt_guidance(session)
    assert 'provide the plan now; missing genre alone is not a blocker' in guidance
    assert 'ask one focused question for missing genre or duration before' not in guidance
    assert 'instrumental scope, quiet opening/ending and narration prohibitions' in guidance
    assert 'including across revisions' in guidance
    assert request in messages[-1]['content']
    assert 'Return exactly one concise, useful question' not in session.response_contract_block
    assert 'The user forbids new lyrics' in session.response_contract_block


def test_guided_discovery_can_still_clarify_missing_plan_inputs():
    session = session_for('Help me plan a DJ set. Ask only one question at a time.')
    prompt = build_system_prompt(session)
    assert 'Return exactly one concise, useful question' in prompt
    assert 'clarification is permitted' in prompt


def test_plan_guidance_does_not_invent_a_missing_style_or_change_supplied_tempo():
    session = session_for('Give the complete quiet 30-minute DJ set plan at 103 BPM. No speaking.')
    guidance = task_prompt_guidance(session)
    assert 'State optional style assumptions briefly' in guidance
    assert 'BPM bounds' in guidance and 'duration' in guidance
    assert 'house' not in guidance and '120' not in guidance
