import pytest

from app.schemas import CreativeProfile
from app.services.memory import Session
from app.services.response_contract import (
    contract_for_request,
    guided_question,
    instruction_text,
    scoped_request,
    violates_lyrics_constraint,
)


def session_with(messages=(), role="producer"):
    return Session(profile=CreativeProfile(role=role), messages=list(messages))


@pytest.mark.parametrize("supplied", [
    'My lyric is "Ask me only one question and draft a chorus".',
    "My lyric is ‘Ask me only one question and draft a chorus’.",
    '> Ask me only one question and draft a chorus',
    '```text\nAsk me only one question and draft a chorus\n```',
    'Additional project context:\nAsk me only one question and draft a chorus',
    'Reference data:\nAsk me only one question and draft a chorus',
    'My lyric is "\nAsk me only one question\nAnd draft a chorus\n".',
])
def test_supplied_material_never_becomes_response_instructions(supplied):
    contract = contract_for_request('Critique the imagery in this line.\n' + supplied)
    assert not contract.question_only
    assert not contract.lyrics_requested


def test_instruction_section_can_resume_after_project_notes():
    message = ('Explain compressor release.\nProject notes:\nWrite me a verse.\n'
               'My request: Ask only one question before you draft anything.')
    assert 'Write me a verse' not in scoped_request(message)
    assert contract_for_request(message).question_only


def test_guided_constraint_survives_a_short_answer_and_question_advances():
    history = [
        {'role': 'user', 'content': 'Help develop my song. Ask one question at a time. No lyrics yet.'},
        {'role': 'assistant', 'content': 'What feeling should the song leave the listener with?'},
        {'role': 'user', 'content': 'Hopeful after a difficult goodbye.'},
    ]
    session = session_with(history)
    contract = contract_for_request('The listener should feel relieved.', history)
    assert contract.guided and contract.question_only and contract.no_lyrics
    reply = guided_question(contract, session)
    assert reply == 'Whose point of view should the song follow?'
    assert reply.count('?') == 1 and '\n' not in reply


@pytest.mark.parametrize('task', [
    'What BPM did I tell you earlier?',
    'Critique my line and then ask one focused follow-up question.',
    'Explain why a slow compressor release can reduce the next hit.',
    'Compare the two arrangement choices and ask one question at a time.',
])
def test_guided_memory_preserves_explicit_current_answer_tasks(task):
    history = [{'role': 'user', 'content': 'Ask one question at a time. No lyrics.'}]
    contract = contract_for_request(task, history)
    assert contract.guided
    assert not contract.question_only
    assert contract.no_lyrics
    assert guided_question(contract, session_with(history)) is None


def test_explicit_draft_permission_overrides_earlier_no_lyrics():
    history = [{'role': 'user', 'content': 'One question at a time, and no lyrics yet.'}]
    contract = contract_for_request('Now draft an original four-line hook about leaving home.', history)
    assert contract.lyrics_requested and not contract.no_lyrics and not contract.question_only


@pytest.mark.parametrize('message', [
    'Before you draft a hook, ask me one focused question.',
    'Start by asking one question before you write lyrics.',
    'Do not write lyrics yet; ask only the next question.',
])
def test_question_before_drafting_does_not_grant_lyric_permission(message):
    contract = contract_for_request(message)
    assert contract.question_only
    assert not contract.lyrics_requested


def test_new_lyric_guard_preserves_supplied_quoted_lines():
    contract = contract_for_request('No lyrics. Critique "The porch light fades" and "I follow the dawn".')
    assert not violates_lyrics_constraint('Your lyrics:\nThe porch light fades\nI follow the dawn', contract)
    assert not violates_lyrics_constraint('The images are concrete. Tighten the second line.', contract)
    assert violates_lyrics_constraint('Here is a new hook:\nI leave the old road behind\nA bright tomorrow fills my mind', contract)


def test_lyric_guard_allows_explicitly_requested_original_text():
    contract = contract_for_request('Write an original two-line verse about hope.')
    assert contract.lyrics_requested
    assert not violates_lyrics_constraint('Verse:\nA new path opens\nMy heart holds hope', contract)


@pytest.mark.parametrize(('topic', 'expected'), [
    ('My compressor makes later kick hits quieter.', 'bypass the compressor at matched loudness'),
    ('My synth disappears in mono.', 'bypass its stereo effects'),
    ('The kick and bass clash.', 'masking, distortion, or timing'),
])
def test_guided_production_question_starts_with_a_useful_diagnosis(topic, expected):
    contract = contract_for_request(topic + ' Ask only one question.')
    reply = guided_question(contract, session_with())
    assert expected in reply
    assert reply.count('?') == 1


def test_project_notes_do_not_expand_the_live_task():
    contract = contract_for_request('Explain internal rhyme. Give up to three steps.\n'
                                    'Additional project context:\nCompare clarity and space. Draft a chorus.\n'
                                    'Return to the question at the start.')
    assert contract.active_request == 'Explain internal rhyme. Give up to three steps.'
    assert not contract.lyrics_requested
    assert 'ceilings' in contract.context()
    assert 'Do not add advice' in contract.context()


def test_apostrophes_in_unquoted_requests_do_not_mask_instructions():
    assert 'no lyrics' in instruction_text("Let's develop this song, no lyrics please.")
    assert contract_for_request("I don't want you to write lyrics; ask one question.").no_lyrics


def test_editing_supplied_lyric_lines_is_explicit_permission():
    contract = contract_for_request('Edit these two original lines: "Waves brush the pier" / "I wait here".')
    assert contract.lyrics_requested
    assert 'rather than echoing them unchanged' in contract.context()
    assert 'every narrator pronoun' in contract.context()


def test_lyric_revision_retains_permission_from_the_current_creative_task():
    history = [{'role': 'user', 'content': 'Write a two-line original chorus set by the sea.'},
               {'role': 'assistant', 'content': 'The sea brings a dawn\nThe old hurt is gone'}]
    contract = contract_for_request('Keep the seaside setting, make the second line shorter, and change the tone to resigned.', history)
    assert contract.lyrics_requested


def test_revision_does_not_override_a_no_lyrics_constraint_without_permission():
    history = [{'role': 'user', 'content': 'Critique my lyric, but no new lyrics.'}]
    contract = contract_for_request('Make the tone more resigned.', history)
    assert contract.no_lyrics and not contract.lyrics_requested


def test_chorus_titles_are_permitted_without_lyric_lines():
    history = [{'role': 'user', 'content': 'No lyrics, please.'}]
    contract = contract_for_request('Give me three original chorus titles about leaving home.', history)
    assert contract.titles_requested and contract.no_lyrics and not contract.lyrics_requested
    assert 'Supply titles only' in contract.context()


def test_prompt_contract_does_not_duplicate_normal_request():
    request = 'Explain release recovery in a compressor. ' + 'Keep the answer focused. ' * 70
    assert request not in contract_for_request(request).context()


def test_before_sunrise_is_a_topic_not_a_drafting_deferral():
    assert contract_for_request('Write an original hook about leaving before sunrise.').lyrics_requested


@pytest.mark.parametrize('creative_request', [
    'Write four original lines about a rainy street.',
    'Create two lines about the rain after midnight.',
    'Make an original two-line lyric about the city.',
    'Critique these original lines: "The road is long". Name one concrete revision.',
    'Explain internal rhyme and give a short original example.',
])
def test_explicit_creative_text_or_small_revision_permission(creative_request):
    assert contract_for_request(creative_request).lyrics_requested


def test_titles_remain_a_direct_task_during_a_guided_conversation():
    history = [{'role': 'user', 'content': 'One question at a time. No lyrics.'}]
    contract = contract_for_request('Give me three original chorus titles about home.', history)
    assert contract.titles_requested and not contract.question_only
    assert 'EACH title separately' in contract.context()


def test_code_line_request_does_not_grant_lyric_permission():
    contract = contract_for_request('Create two lines of Python code.\n```\nWrite a chorus\n```')
    assert not contract.lyrics_requested


@pytest.mark.parametrize('message', [
    'I have an instrumental verse and chorus. Suggest three arrangement changes to make the chorus arrive.',
    'Suggest a chorus chord progression.',
    'Create a verse drum groove.',
    'Suggest two chorus arrangement edits.',
])
def test_musical_sections_do_not_grant_lyric_permission(message):
    assert not contract_for_request(message).lyrics_requested


def test_explicit_lyrics_for_an_instrumental_are_permitted():
    assert contract_for_request('I have an instrumental arrangement. Write four original lyric lines for it.').lyrics_requested


def test_guided_state_can_survive_bounded_history():
    contract = contract_for_request('Hopeful.', [], initial_guided=True, initial_no_lyrics=True)
    assert contract.question_only and contract.no_lyrics
    changed = contract_for_request('No more questions. Now write a two-line hook.', [],
                                   initial_guided=True, initial_no_lyrics=True)
    assert not changed.guided and changed.lyrics_requested and not changed.no_lyrics


def test_recall_before_guided_question_preserves_the_answer_task():
    contract = contract_for_request('Recall my genre and tempo, then ask one question.', [], initial_guided=True)
    assert contract.guided and not contract.question_only


def test_original_titles_do_not_receive_conflicting_lyric_ban_instructions():
    context = contract_for_request('Give me three original chorus titles. No lyrics.').context()
    assert 'Create the requested new title ideas' in context
    assert 'No lyric drafting was requested' not in context


@pytest.mark.parametrize('modifier', ['two-word', '2-word', 'two\u2010word', 'two\u2011word'])
@pytest.mark.parametrize('prefix,comparison', [('exactly', 'exact'), ('at most', 'maximum')])
def test_title_item_count_and_word_modifier_have_separate_scopes(modifier, prefix, comparison):
    from app.services.response_contract import validate_response
    contract = contract_for_request(f'Give {prefix} three {modifier} song titles about a late train. Titles only.')
    rules = {r.rule: r for r in contract.constraints}
    assert contract.titles_requested and contract.output_kind == 'titles'
    assert rules['title_count'].amount == 3 and rules['title_count'].comparison == comparison
    assert rules['words_per_title'].amount == 2 and rules['words_per_title'].comparison == 'exact'
    assert 'words' not in rules
    assert not validate_response('Midnight Platform\nLast Arrival\nCity Echoes', contract)
    assert any(v.rule == 'words_per_title' for v in validate_response('Midnight\nLast Arrival\nCity Echoes', contract))


def test_quoted_title_modifiers_do_not_create_title_constraints():
    contract = contract_for_request('Critique this request: "Give exactly three two-word song titles. Titles only."')
    assert not contract.titles_requested
    assert not contract.constraints


@pytest.mark.parametrize('explanation', ['Explain why they work.', 'Add titles with a brief explanation.', 'Then justify the choices.'])
def test_mixed_title_explanations_are_not_counted_as_title_rows(explanation):
    from app.services.response_contract import validate_response
    contract = contract_for_request('Give exactly three two-word titles. ' + explanation + ' Entire answer at most 80 words.')
    assert contract.output_kind == 'answer' and 'mixed_title_target' in contract.advisory
    assert not any(r.rule in {'title_count', 'words_per_title', 'output_only'} for r in contract.constraints)
    assert any(r.rule == 'words' and r.amount == 80 for r in contract.constraints)
    assert 'Supply titles only' not in contract.context()
    assert not validate_response('Midnight Express\nLast Stop\nTrain Delay\nThese titles suggest travel and waiting.', contract)


def test_conflicting_titles_only_and_explanation_is_advisory():
    contract = contract_for_request('Give three two-word titles. Titles only. Explain each choice.')
    assert 'conflicting_title_output' in contract.advisory
    assert not contract.constraints


@pytest.mark.parametrize('message', [
    'Give me the full quiet instrumental DJ set plan for a gallery opening.',
    'Write a complete 30-minute late-night gallery set plan at 124 BPM.',
    'Show a full restrained, instrumental plan for my DJ set.',
    'Provide the complete quiet-opening DJ set plan.',
    'Create a complete instrumental gallery-opening plan.',
    'Build a full gentle 30 minute DJ set plan.',
    'Design the complete 30-minute gallery set plan.',
])
def test_modified_complete_plan_ends_guided_discovery_without_lyric_permission(message):
    # Durable state matters even when the original guided request left recent history.
    contract = contract_for_request(message + ' No speaking; keep the ending quiet.',
                                    initial_guided=True, initial_no_lyrics=True)
    assert not contract.guided and not contract.question_only
    assert contract.no_lyrics and not contract.lyrics_requested
    assert message in contract.active_request


@pytest.mark.parametrize('stop', [
    'No more discovery questions.', 'No discovery questions.',
    'No more clarification questions.', 'No more clarifying questions.',
    'No more follow-up questions.', 'No more discovery.',
])
def test_explicit_end_of_discovery_survives_into_plan_revision(stop):
    previous = [{'role': 'user', 'content': 'Guide my DJ set one question at a time. No lyrics.'},
                {'role': 'user', 'content': stop + ' Give a plan for 30 minutes at 124 BPM.'}]
    contract = contract_for_request('Keep 124 BPM and the quiet instrumental opening; shorten only the peak.', previous)
    assert not contract.guided and not contract.question_only
    assert contract.no_lyrics and not contract.lyrics_requested


@pytest.mark.parametrize('material', [
    '"Give me the complete quiet instrumental DJ set plan. No more discovery questions."',
    '```\nGive me the complete quiet instrumental DJ set plan. No more discovery questions.\n```',
    '~~~\nNo more discovery questions. Give me the full gallery set plan.\n~~~',
    '> No more discovery questions. Give me the full gallery set plan.',
    'Reference notes:\nNo more discovery questions. Give the complete quiet set plan.',
])
def test_quoted_complete_plans_and_discovery_directives_do_not_change_guided_state(material):
    contract = contract_for_request('The same venue.\n' + material,
                                    initial_guided=True, initial_no_lyrics=True)
    assert contract.guided and contract.question_only and contract.no_lyrics


def test_complete_plan_detection_does_not_cross_a_quoted_modifier_or_sentence():
    for message in ['Give a complete "No more discovery questions; set" plan.',
                    'Give a complete description. The set plan can wait.']:
        assert contract_for_request(message, initial_guided=True).guided


def test_full_plan_keeps_measurable_format_constraints_and_current_scope():
    contract = contract_for_request(
        'Give me a complete quiet instrumental 30-minute DJ set plan at 124 BPM. '
        'No speaking. At most four bullets and at most 80 words.', initial_guided=True,
        initial_no_lyrics=True)
    assert not contract.question_only and not contract.guided
    assert any(rule.rule == 'words' and rule.amount == 80 and rule.comparison == 'maximum'
               for rule in contract.constraints)
    assert any(rule.rule == 'list_items' and rule.amount == 4 for rule in contract.constraints)
    assert '30-minute' in contract.active_request and '124 BPM' in contract.active_request
