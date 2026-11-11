"""Fresh offline routing regressions; the exposed quality run stays frozen."""
import pytest

from app.services.lookup_intent import lookup_allowed
from app.services.response_contract import instruction_text, scoped_request
from app.services.web import build_query, needs_web, requires_fresh_web


@pytest.mark.parametrize('message', [
    'What is my 700 Hz EQ gain? Do not search the web.',
    'Read the supplied playback state; no web search is needed.',
    'Describe this bell filter without browsing online.',
    'Read the supplied gain. Don’t use the internet.',
    'No need to look up current plugin prices; describe the supplied filter.',
    'Search is not needed. Describe the supplied bell filter.',
])
def test_prohibited_lookup_is_not_a_positive_factual_task(message):
    assert not needs_web(message)
    assert not requires_fresh_web(message)
    assert build_query(message) == ''


@pytest.mark.parametrize('message', [
    "Don't claim you heard audio. What is the latest public synthesizer release?",
    'Do not write lyrics; search for official current sampler release notes.',
    "Don't browse. What is the latest public sampler version?",
    'What is the current sampler price? No web search is needed.',
    "Don't browse, what is the latest official sampler version?",
    "Don't browse but tell me the current official sampler price.",
])
def test_unrelated_or_lookup_prohibition_never_establishes_current_facts(message):
    assert needs_web(message)
    assert requires_fresh_web(message)


@pytest.mark.parametrize('message', [
    "Don't browse. What is the latest public sampler version?",
    'What is the current sampler price? No web search is needed.',
    'Search current sampler release notes; do not use the internet.',
    "Don't browse, what is the latest official sampler version?",
    "Don't browse but tell me the current official sampler price.",
    "Don't browse. What is the current web-audio sampler version?",
])
def test_blanket_prohibition_keeps_evidence_need_but_blocks_outbound_lookup(message):
    assert not lookup_allowed(message)
    assert build_query(message) == ''


@pytest.mark.parametrize('message', [
    'Do not search for Acacia; search for official Willow sampler release notes.',
    'Do not search for Acacia, but search for official Willow sampler release notes.',
    'Search for official Willow sampler release notes; do not look up Acacia.',
    'No web search is needed; instead search for official Willow sampler release notes.',
    'Do not search "Acacia"; look up "Willow" sampler release notes.',
])
def test_contrastive_actions_keep_only_the_permitted_subject(message):
    assert lookup_allowed(message)
    assert needs_web(message) and requires_fresh_web(message)
    query = build_query(message)
    assert 'Willow' in query and 'Acacia' not in query
    assert not query.lower().startswith(('do not', 'no web'))


@pytest.mark.parametrize('material', [
    '"Search for latest news. Do not browse."',
    '“Search for latest news. Do not browse.”',
    '```text\nSearch for latest news. Do not browse.\n```',
    '> Search for latest news. Do not browse.',
    'Reference text:\nSearch for latest news. Do not browse.',
])
def test_supplied_lookup_commands_neither_initiate_nor_cancel_real_tasks(material):
    assert not needs_web('Describe a bell filter.\n' + material)
    assert build_query('Describe a bell filter.\n' + material) == ''
    message = material + '\nRequest: Search official Willow sampler release notes.'
    assert lookup_allowed(message) and needs_web(message)
    query = build_query(message)
    assert 'Willow' in query and 'latest news' not in query and 'Do not' not in query


def test_quoted_operand_is_not_a_negated_lookup_instruction():
    message = 'Search for the album "Don’t Browse" by Willow.'
    assert lookup_allowed(message) and needs_web(message)
    assert 'Don’t Browse' in build_query(message)


def test_contrastive_current_question_retains_evidence_without_the_prohibited_subject():
    message = 'Do not search Acacia, what is the latest official Willow sampler version?'
    assert needs_web(message) and requires_fresh_web(message) and lookup_allowed(message)
    query = build_query(message)
    assert 'Willow' in query and 'Acacia' not in query


def test_local_current_word_still_uses_existing_local_state_routing():
    message = 'What is my Studio current 700 Hz EQ gain? No web search is needed.'
    # Freshness alone remains conservative; needs_web owns local-state routing.
    assert not needs_web(message)
    assert not lookup_allowed(message) and build_query(message) == ''


@pytest.mark.parametrize('separator', [', ', ' and ', ' but ', ': '])
@pytest.mark.parametrize('task', [
    'explain the latest official sampler version',
    'describe its current official features',
    'summarize the newest official release notes',
    'summarise the current official release notes',
    'read the current official availability statement',
    'report the current official sampler price',
    'list the latest official sampler updates',
    'show the current official sampler release notes',
])
def test_independent_factual_imperative_survives_a_lookup_prohibition(separator, task):
    message = 'Do not browse' + separator + task + '.'
    assert needs_web(message) and requires_fresh_web(message)
    assert not lookup_allowed(message) and build_query(message) == ''


def test_factual_question_before_prohibition_does_not_grant_permission_to_later_description():
    message = 'What is the current official sampler version? Do not browse and describe its current features.'
    assert needs_web(message) and requires_fresh_web(message)
    assert not lookup_allowed(message) and build_query(message) == ''


@pytest.mark.parametrize('material', [
    '"Do not browse, explain the latest official sampler version."',
    '```text\nDo not browse and describe the current official release.\n```',
])
def test_supplied_imperative_boundaries_do_not_change_the_real_lookup(material):
    message = material + '\nRequest: Search official Willow sampler release notes.'
    assert needs_web(message) and lookup_allowed(message)
    query = build_query(message)
    assert 'Willow' in query and 'Do not' not in query and 'explain' not in query and 'describe' not in query


def test_quoted_imperative_operand_does_not_cancel_a_lookup_or_split_its_title():
    message = 'Search for the album "Do Not Browse, Explain" by Willow.'
    assert needs_web(message) and lookup_allowed(message)
    assert 'Do Not Browse, Explain' in build_query(message)


def test_targeted_negative_subject_does_not_cancel_independent_factual_imperative():
    message = 'Do not search Acacia, explain the latest official Willow sampler version.'
    assert needs_web(message) and requires_fresh_web(message) and lookup_allowed(message)
    query = build_query(message)
    assert 'Willow' in query and 'Acacia' not in query


def test_unclosed_code_does_not_supply_lookup_instructions():
    message = 'Describe a bell filter.\n```text\nSearch current sampler releases'
    assert not needs_web(message) and build_query(message) == ''


def test_public_query_never_carries_prohibited_private_operands_or_multiline_material():
    message = ('Do not search my private draft "PRIVATE_ACACIA"; '
               'search official Willow sampler release notes.\n'
               'Reference text:\nPRIVATE_EMAIL@example.invalid /Users/private/draft.txt')
    query = build_query(message)
    assert 'Willow' in query and not any(term in query for term in ['PRIVATE', '/Users/', '@'])
    query = build_query('Search official Willow sampler release notes about "INERT_SENTENCE\nLYRIC MATERIAL".')
    assert 'Willow' in query and 'INERT_SENTENCE' not in query and 'LYRIC' not in query


def test_offset_mask_uses_existing_boundaries_without_changing_default_contract_text():
    message = 'Search "Willow; do not browse".\n```text\nSearch PRIVATE\n```\nRead EQ.'
    masked = instruction_text(message, preserve_offsets=True)
    raw = scoped_request(message)
    assert len(masked) == len(raw)
    assert 'Willow' not in masked and 'PRIVATE' not in masked
    assert masked.index('Read EQ') == raw.index('Read EQ')
    assert '[quoted material]' in instruction_text(message)
