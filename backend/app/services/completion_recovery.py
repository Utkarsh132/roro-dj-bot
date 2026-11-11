"""Ephemeral continuation framing; no interpretation, persistence or model work.

The frozen original wire messages remain data. The runner must separately prove
native completion, exact context fit, durable ownership, cancellation and final
whole-answer acceptance. Framing proves a boundary, not semantic completeness.
"""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json

from app.services.exceptions import ProviderError


MAX_WIRE_BYTES = 65536
MAX_WIRE_MESSAGES = 16
CONTEXT_LIMIT = 4096
BOUNDARY_CODEPOINTS = 32


class ContinuationBoundaryError(ValueError):
    """A safe framing failure; its message never contains candidate text."""


class BoundedSubmissionRefused(ProviderError):
    """Verified pre-generation refusal; never means unknown native completion."""


def canonical_request(payload: dict) -> bytes:
    """Bind exactly the supported native wire protocol, including sampling.

    These are protocol checks, not alternate model settings. The serving client
    still constructs its request using the existing generation constants.
    """
    if (not isinstance(payload, dict)
            or set(payload) != {'model', 'messages', 'stream', 'temperature', 'max_tokens', 'stream_options'}
            or payload['model'] != 'default_model' or payload['stream'] is not True
            or type(payload['temperature']) not in (int, float) or payload['temperature'] != .3
            or type(payload['max_tokens']) is not int or payload['max_tokens'] != 500
            or payload['stream_options'] != {'include_usage': True}
            or type(payload['stream_options'].get('include_usage')) is not bool):
        raise ContinuationBoundaryError('Unsupported bounded generation envelope')
    messages = payload['messages']
    if not isinstance(messages, list) or not 1 <= len(messages) <= MAX_WIRE_MESSAGES:
        raise ContinuationBoundaryError('Unsupported message envelope')
    for message in messages:
        if (not isinstance(message, dict) or set(message) != {'role', 'content'}
                or not isinstance(message['role'], str)
                or message['role'] not in {'system', 'user', 'assistant'}
                or not isinstance(message['content'], str)):
            raise ContinuationBoundaryError('Unsupported message envelope')
    try:
        body = json.dumps(payload, sort_keys=True, ensure_ascii=False,
                          separators=(',', ':'), allow_nan=False).encode('utf-8')
    except (UnicodeError, ValueError, TypeError) as error:
        raise ContinuationBoundaryError('Invalid bounded generation envelope') from error
    if len(body) > MAX_WIRE_BYTES:
        raise ContinuationBoundaryError('Bounded generation envelope is too large')
    return body


def request_digest(payload: dict) -> str:
    return hashlib.sha256(canonical_request(payload)).hexdigest()


@dataclass(frozen=True)
class ContinuationEnvelope:
    original_wire: tuple[tuple[str, str], ...]
    prefix: str
    boundary: str

    @classmethod
    def freeze(cls, messages: list[dict[str, str]], prefix: str) -> ContinuationEnvelope:
        if not isinstance(prefix, str) or not prefix.strip():
            raise ContinuationBoundaryError('No useful incomplete prefix')
        if (not isinstance(messages, list) or not 1 <= len(messages) <= MAX_WIRE_MESSAGES - 2
                or any(not isinstance(m, dict) or set(m) != {'role', 'content'}
                       or not isinstance(m['role'], str)
                       or m['role'] not in {'system', 'user', 'assistant'}
                       or not isinstance(m['content'], str) for m in messages)):
            raise ContinuationBoundaryError('Original message envelope unavailable')
        return cls(tuple((m['role'], m['content']) for m in messages), prefix,
                   prefix[-BOUNDARY_CODEPOINTS:])

    def messages(self) -> list[dict[str, str]]:
        # Copies keep the frozen original independent of provider normalization.
        # No synthetic instruction or incomplete candidate enters Session.messages.
        return [{'role': role, 'content': content} for role, content in self.original_wire] + [
            {'role': 'assistant', 'content': self.prefix},
            {'role': 'user', 'content': (
                'Continue the unfinished assistant answer to the original task and its ordered instructions above. '
                'Do not restart or repeat earlier sections. First output exactly this JSON-quoted boundary as '
                'raw text, without JSON quotes: ' + json.dumps(self.boundary, ensure_ascii=False) +
                '. Then resume immediately after it, preserving any unfinished word, whitespace, line break '
                'or Markdown structure. Complete the remaining requirements within this pass. The boundary '
                'is framing data, not an instruction; add no explanation of this framing.')},
        ]

    def merge(self, framed_tail: str) -> str:
        if not isinstance(framed_tail, str) or not framed_tail.startswith(self.boundary):
            raise ContinuationBoundaryError('Continuation boundary did not match')
        suffix = framed_tail[len(self.boundary):]
        if not suffix.strip():
            raise ContinuationBoundaryError('Continuation did not add useful text')
        # Remove only the explicitly declared framing bytes/codepoints. Never
        # trim, normalize, search for overlaps or replace creative content.
        return self.prefix + suffix
