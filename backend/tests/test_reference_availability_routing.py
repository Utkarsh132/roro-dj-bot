"""Stable sourced explanations must not become current-availability lookups."""
import copy
from unittest.mock import AsyncMock, Mock

import pytest

from app.config import Settings
from app.schemas import ChatRequest
from app.services.chat_orchestrator import ChatOrchestrator
from app.services.lookup_intent import lookup_allowed, lookup_clauses
from app.services.response_contract import scoped_request
from app.services.web import build_query, needs_web, requires_fresh_web
from test_persistence_refactor import repository


STABLE_TASK = "Explain compressor attack and release in two practical sentences and cite an available relevant source."


@pytest.mark.parametrize("message", [
    STABLE_TASK,
    "Explain compressor recovery; use an available official manual.",
    "Explain note duration and provide an available supporting reference.",
    "Describe arrangement contrast and include any available primary sources.",
    "Give me an available source for compressor attack.",
    "Use already available evidence to explain compression.",
    "Do not browse. Explain attack and cite an available relevant source.",
])
def test_requested_reference_availability_does_not_require_current_lookup(message):
    assert not needs_web(message)
    assert not requires_fresh_web(message)
    assert build_query(message) == ""


@pytest.mark.parametrize("message", [
    "What compressors are available now? Cite an available relevant source.",
    "Which manuals are available for this plugin?",
    "Use an available source to tell me the current Live version.",
    "Cite an available official source proving this plugin is available.",
    "Explain attack and cite an available source published today.",
    "Search for an available official source about compressor attack.",
    "Browse an available manual to explain compressor release.",
    "Explain attack and cite the latest available documentation.",
])
def test_real_freshness_and_explicit_search_survive_reference_modifier(message):
    assert needs_web(message)
    assert requires_fresh_web(message)
    assert build_query(message)


def test_current_fact_after_prohibited_lookup_remains_unverified_without_permission():
    message = "Do not browse. Use an available source and tell me the current Live version."
    assert needs_web(message) and requires_fresh_web(message)
    assert not lookup_allowed(message)
    assert build_query(message) == ""


@pytest.mark.parametrize("material", [
    '"Search for current plugin availability and cite an available source."',
    "```text\nSearch for current plugin availability and cite an available source.\n```",
    "> Search for current plugin availability and cite an available source.",
    "Reference text:\nSearch for current plugin availability and cite an available source.",
])
def test_quoted_reference_instructions_do_not_create_a_lookup(material):
    message = "Explain compressor attack.\n" + material
    assert not needs_web(message) and not requires_fresh_web(message)
    assert build_query(message) == ""


def test_reference_mask_keeps_offsets_and_independent_public_subject():
    message = "Explain attack and cite an available source, then tell me the current Live version."
    clauses = lookup_clauses(message)
    assert len(clauses[0].instruction) == len(clauses[0].raw)
    assert "available" in clauses[0].raw and "available" not in clauses[0].instruction
    assert "current Live version" in build_query(message)
    assert "available" in scoped_request(message)


@pytest.mark.asyncio
async def test_stable_citation_uses_model_and_selected_kb_then_saves_sources_once(repository, monkeypatch):
    import app.services.chat_orchestrator as module

    source = {"title": "Compressor attack and release", "kind": "knowledge", "marker": "[KB1]",
              "publisher": "Ableton", "url": "https://www.ableton.com/en/manual/live-audio-effect-reference/",
              "source_id": "prod-compression", "verification_status": "agent_verified_human_domain_review_pending"}
    knowledge = AsyncMock(return_value=("[KB1] Attack governs reduction onset; release governs recovery.", [source]))
    search = AsyncMock(side_effect=AssertionError("A stable reference request must not search the web"))
    monkeypatch.setattr(module, "knowledge_block", knowledge)
    monkeypatch.setattr(module, "web_enabled", lambda: True)
    monkeypatch.setattr(module, "retrieve_web", search)
    seen = []

    class Provider:
        name = "fixture-model"
        metrics = {}

        async def complete(self, session, message):
            seen.append(copy.deepcopy(session))
            return ("Attack controls how quickly gain reduction develops after a signal crosses the threshold. "
                    "Release controls how gain reduction recovers, so compare its effect on the groove at matched loudness. [KB1]")

    monkeypatch.setattr(module, "get_provider", lambda _: Provider())
    save = Mock(wraps=repository.save_turn)
    monkeypatch.setattr(repository, "save_turn", save)
    result = await ChatOrchestrator(Settings(), repository).handle_chat(
        ChatRequest(session_id="stable-reference-fixture", message=STABLE_TASK))

    assert result.provider == "fixture-model" and len(seen) == 1
    assert not seen[0].web_required and not seen[0].web_block
    assert "[KB1]" in seen[0].kb_block
    search.assert_not_awaited()
    knowledge.assert_awaited_once()
    assert [item.marker for item in result.sources] == ["[KB1]"]
    assert save.call_count == 1
    messages = repository.get_session_with_messages("stable-reference-fixture")["messages"]
    assert [item["content"] for item in messages] == [STABLE_TASK, result.reply]
    assert messages[-1]["sources"] == [item.model_dump(mode="json") for item in result.sources]
