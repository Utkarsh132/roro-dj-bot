"""Prepare a bounded native request without submitting generation work.

Only the existing authenticated model transport is used. No approximate token
count or changed epoch can authorize a continuation. The native engine must
also recheck this exact body before prefill; a count response alone is not an
acceptance/completion acknowledgement.
"""
from __future__ import annotations

from dataclasses import dataclass
import asyncio
import hashlib
import json
import re

import httpx

from app.services.completion_recovery import (
    CONTEXT_LIMIT, ContinuationBoundaryError, canonical_request,
)

TOKEN_COUNT_PROTOCOL = 'roro-token-count-v1'
MAX_PRIVATE_RESPONSE_BYTES = 2048


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ContinuationBoundaryError('Ambiguous native context response')
        result[key] = value
    return result


async def _private_json(client, method, url, *, headers, content=None):
    # Bound the whole operation and bytes before JSON parsing; per-read HTTPX
    # timeouts alone allow an indefinitely slow sequence of small chunks.
    async with asyncio.timeout(5):
        async with client.stream(method, url, headers=headers, content=content, timeout=5) as response:
            response.raise_for_status()
            chunks, size = [], 0
            async for chunk in response.aiter_bytes():
                size += len(chunk)
                if size > MAX_PRIVATE_RESPONSE_BYTES:
                    raise ContinuationBoundaryError('Native context response exceeded its bound')
                chunks.append(chunk)
            return json.loads(b''.join(chunks), object_pairs_hook=_unique_object)


@dataclass(frozen=True)
class BoundedNativeRequest:
    body: bytes
    epoch: str
    payload_sha256: str
    prompt_tokens: int

    def __post_init__(self):
        try:
            valid = (isinstance(self.body, bytes) and len(self.body) <= 65536
                and isinstance(self.epoch, str) and re.fullmatch(r'[a-f0-9]{32}', self.epoch) is not None
                and hashlib.sha256(self.body).hexdigest() == self.payload_sha256
                and type(self.prompt_tokens) is int and 0 <= self.prompt_tokens <= CONTEXT_LIMIT - 500
                and canonical_request(json.loads(self.body)) == self.body)
        except (ValueError, TypeError, UnicodeError):
            valid = False
        if not valid:
            raise ContinuationBoundaryError('Bounded native request binding is invalid') from None

    def headers(self) -> dict[str, str]:
        return {'X-Roro-Expected-Epoch': self.epoch,
                'X-Roro-Payload-SHA256': self.payload_sha256,
                'X-Roro-Context-Limit': str(CONTEXT_LIMIT),
                'Content-Type': 'application/json'}


async def count_bounded_request(client: httpx.AsyncClient, base_url: str,
                                control_headers: dict[str, str], predecessor_epoch: str,
                                payload: dict) -> BoundedNativeRequest:
    body = canonical_request(payload)
    if (not isinstance(predecessor_epoch, str)
            or re.fullmatch(r'[a-f0-9]{32}', predecessor_epoch) is None
            or set(control_headers) != {'X-Roro-Model-Control'}
            or not isinstance(control_headers['X-Roro-Model-Control'], str)
            or not control_headers['X-Roro-Model-Control']):
        raise ContinuationBoundaryError('Verified native predecessor is unavailable')
    digest = hashlib.sha256(body).hexdigest()
    base = base_url.rstrip('/')
    try:
        capability = await _private_json(client, 'GET', base + '/roro/capabilities', headers=control_headers)
        if (not isinstance(capability, dict)
                or capability.get('protocol') != 'roro-generation-control-v1'
                or capability.get('engine_ready') is not True
                or capability.get('token_count_protocol') != TOKEN_COUNT_PROTOCOL
                or capability.get('epoch') != predecessor_epoch):
            raise ContinuationBoundaryError('Exact native context checking is unavailable')
        counted = await _private_json(client, 'POST', base + '/roro/token-count', content=body,
            headers={**control_headers, 'X-Roro-Expected-Epoch': predecessor_epoch,
                     'Content-Type': 'application/json'})
    except (httpx.HTTPError, ValueError, TypeError, TimeoutError):
        # HTTP/JSON failures can include URLs or reflected private input. Keep
        # neither their bodies nor exception strings in application diagnostics.
        raise ContinuationBoundaryError('Exact native context checking is unavailable') from None
    expected_keys = {'protocol', 'epoch', 'payload_sha256', 'prompt_tokens', 'fits_context'}
    if (not isinstance(counted, dict) or set(counted) != expected_keys
            or counted['protocol'] != TOKEN_COUNT_PROTOCOL
            or counted['epoch'] != predecessor_epoch or counted['payload_sha256'] != digest
            or type(counted['prompt_tokens']) is not int or counted['prompt_tokens'] < 0
            or type(counted['fits_context']) is not bool
            or counted['fits_context'] != (counted['prompt_tokens'] + 500 <= CONTEXT_LIMIT)
            or not counted['fits_context']):
        raise ContinuationBoundaryError('Continuation context could not be verified within its limit')
    return BoundedNativeRequest(body, predecessor_epoch, digest, counted['prompt_tokens'])
