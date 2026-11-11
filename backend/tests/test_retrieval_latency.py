"""Keep first-turn prompts focused while preserving citation provenance."""
from unittest.mock import AsyncMock

import pytest

from app.services import rag


@pytest.mark.asyncio
@pytest.mark.parametrize("question, expected", [
    ("What should I check first when my kick and bass clash?", "Muddy kick bass"),
    ("My pad disappears in mono. What should I check first?", "Mono"),
])
async def test_practical_questions_prioritize_the_named_diagnostic(question, expected):
    kb = rag.KnowledgeBase()
    kb.retrieval_mode = "keyword"
    hits = await kb.search(question)
    assert hits and expected.casefold() in hits[0].title.casefold()
    assert all("Minimoog" not in hit.title for hit in hits)


@pytest.mark.asyncio
async def test_named_history_still_retrieves_historical_evidence():
    kb = rag.KnowledgeBase()
    kb.retrieval_mode = "keyword"
    hits = await kb.search("When did the Minimoog Model D introduce a portable synthesizer?")
    assert hits and "Minimoog" in hits[0].title
    assert hits[0].source_url and hits[0].publisher


@pytest.mark.asyncio
async def test_shorter_prompt_keeps_full_public_source_metadata(monkeypatch):
    chunk = rag.Chunk("verified_production: Synthetic compressor recovery", "Recovery is not output gain.",
        ["compressor", "recovery"], "verified_production.md", publisher="Synthetic primary source",
        source_url="https://example.test/a/long/primary-source-url", published_at="2026-01-01",
        publication_date_source="publisher datePublished", retrieved_at="2026-10-01",
        verification_status="verified", source_excerpt="Synthetic original excerpt")
    kb = AsyncMock()
    kb.search.return_value = [chunk]
    monkeypatch.setattr(rag, "get_kb", lambda: kb)
    block, sources = await rag.knowledge_block("Explain compressor recovery")
    assert chunk.text in block and "[KB1]" in block
    assert chunk.source_url not in block
    assert "published=2026-01-01" in block and "verification=verified" in block
    assert sources[0]["url"] == chunk.source_url
    assert sources[0]["source_excerpt"] == chunk.source_excerpt
    assert sources[0]["publication_date_source"] == chunk.publication_date_source
    assert sources[0]["retrieved_at"] == chunk.retrieved_at
    assert rag.cited_knowledge_sources("Recovery differs from output gain. [KB1]", sources) == sources
    linked, linked_sources = await rag.knowledge_block("Explain compressor recovery and give the source URL")
    assert chunk.source_url in linked
    assert linked_sources == sources
