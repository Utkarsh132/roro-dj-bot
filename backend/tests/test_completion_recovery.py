"""Framing/context-envelope checks; no claim of semantic or native acceptance."""
import copy
import json

import pytest

from app.services.completion_recovery import (
    ContinuationBoundaryError, ContinuationEnvelope, canonical_request, request_digest,
)
from app.services.response_contract import contract_for_request, validate_response


def original():
    return [{'role': 'system', 'content': 'Existing fixed core.'},
            {'role': 'user', 'content': 'Original task, evidence and ordered updates.'}]


def payload(messages):
    return dict(model='default_model', messages=messages, stream=True,
                temperature=.3, max_tokens=500, stream_options={'include_usage': True})


@pytest.mark.parametrize('prefix,suffix', [
    ('The kick and ba', 'ss share the bar.'),
    ('First paragraph.\n\n', 'Next paragraph.'),
    ('    code', ' = 7\n'),
    ('```text\nunfinished', ' example\n```\n'),
    ('A refrain\n', 'A refrain\n'),
    ('e\u0301clipse', ' rises'),
    ('Stage 🎛️ bass', ' waits'),
    ('word—', 'word'),
    ('\n lead ', 'tail\n'),
    ('z' * 40 + 'abc', 'def'),
])
def test_boundary_merge_preserves_exact_text_and_requested_repetition(prefix, suffix):
    envelope = ContinuationEnvelope.freeze(original(), prefix)
    assert envelope.merge(envelope.boundary + suffix) == prefix + suffix
    # Only declared framing is removed; the original echo in a refrain remains.
    assert envelope.boundary == prefix[-32:]


def test_original_wire_and_ordered_updates_remain_frozen_outside_session_history():
    messages = original()
    saved = copy.deepcopy(messages)
    envelope = ContinuationEnvelope.freeze(messages, 'Partial answer ending here ')
    first = envelope.messages()
    messages[-1]['content'] = 'Later unrelated data'
    first[0]['content'] = 'Provider normalization'
    wire = envelope.messages()
    assert wire[:2] == saved
    assert wire[-2] == {'role': 'assistant', 'content': envelope.prefix}
    assert wire[-1]['role'] == 'user' and 'framing data, not an instruction' in wire[-1]['content']
    assert len(wire) == len(saved) + 2


@pytest.mark.parametrize('tail', ['wrong boundary', '', None, [], 123])
def test_missing_or_changed_boundary_refuses_without_exposing_prefix(tail):
    envelope = ContinuationEnvelope.freeze(original(), 'Synthetic private candidate boundary')
    with pytest.raises(ContinuationBoundaryError) as error:
        envelope.merge(tail)
    assert 'Synthetic private' not in str(error.value)


@pytest.mark.parametrize('suffix', ['', ' ', '\n\t'])
def test_echo_alone_or_blank_addition_is_not_a_complete_answer(suffix):
    envelope = ContinuationEnvelope.freeze(original(), 'Partial answer')
    with pytest.raises(ContinuationBoundaryError):
        envelope.merge(envelope.boundary + suffix)


def test_hard_rules_apply_to_merged_words_across_the_boundary():
    contract = contract_for_request('Give one original two-word title. Titles only. Exclude "heart".')
    envelope = ContinuationEnvelope.freeze(original(), 'Broken Hea')
    merged = envelope.merge(envelope.boundary + 'rt')
    assert merged == 'Broken Heart'
    assert 'excluded' in {v.rule for v in validate_response(merged, contract)}


def test_canonical_wire_hash_is_stable_and_utf8_data_is_preserved():
    body = payload(ContinuationEnvelope.freeze(original(), '🎵 line\n').messages())
    wire = canonical_request(body)
    assert json.loads(wire) == body
    assert request_digest(body) == request_digest(dict(reversed(list(body.items()))))
    changed = copy.deepcopy(body)
    changed['messages'][-2]['content'] += ' '
    assert request_digest(changed) != request_digest(body)


@pytest.mark.parametrize('change', [
    {'model': 'another-model'}, {'temperature': .7}, {'max_tokens': 501},
    {'max_tokens': True}, {'stream': False}, {'stream_options': {'include_usage': 1}},
    {'tools': []}, {'messages': [{'role': ['user'], 'content': 'bad role'}]},
    {'messages': [{'role': 'user', 'content': 'data', 'extra': 'override'}]},
])
def test_wire_protocol_rejects_settings_changes_and_hidden_overrides(change):
    body = payload(original())
    body.update(change)
    with pytest.raises(ContinuationBoundaryError):
        canonical_request(body)


def test_wire_limit_counts_utf8_bytes_and_refuses_instead_of_truncating():
    body = payload(original())
    body['messages'][-1]['content'] = '🎵' * 17000
    saved = copy.deepcopy(body)
    with pytest.raises(ContinuationBoundaryError):
        canonical_request(body)
    assert body == saved
