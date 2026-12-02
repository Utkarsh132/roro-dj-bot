"""Evidence selection and state separation, not certification of model answers."""
import pytest
import numpy as np
from unittest.mock import AsyncMock

from app.services import rag
from app.services.response_contract import contract_for_request, music_guidance


@pytest.fixture
def keyword_knowledge(monkeypatch):
    kb = rag.KnowledgeBase()
    kb.retrieval_mode = "keyword"
    monkeypatch.setattr(rag, "_kb", kb)
    return kb


@pytest.mark.asyncio
@pytest.mark.parametrize("query", [
    "How can perceived musical energy change while tempo stays fixed?",
    "How do groove and arrangement shape a DJ set's energy arc?",
    "Can dynamic range alone rank perceived energy across tracks?",
    "Explain how to build perceived musical energy in an instrumental DJ set. No lyrics.",
    "How do vocals and lyrics shape perceived energy at a fixed tempo?",
    "Make a house set more energetic without changing tempo.",
])
async def test_energy_advice_is_relevant_and_explicitly_project_authored(keyword_knowledge, query):
    body, sources = await rag.knowledge_block(query)
    assert sources[0]["source_id"] == "prod-perceived-energy"
    assert sources[0]["url"] is None
    assert sources[0]["verification_status"] == "project_authored_human_domain_review_pending"
    assert "Project-authored craft advice" in body
    assert "BPM, complexity and dynamic range alone cannot reliably rank" in body
    assert "not automatically more energetic" in body
    assert "prod-vocal-masking" not in {s["source_id"] for s in sources}


@pytest.mark.asyncio
@pytest.mark.parametrize("query", [
    "Explain electrical energy in joules.",
    "What does spectral energy and RMS tell me about a track?",
    "Write three song titles about musical energy.",
    'Critique this lyric: "Build perceived musical energy at a fixed tempo." No lyrics.',
    "Critique wording only.\n```\nExplain perceived musical energy and BPM.\n```",
])
async def test_energy_card_does_not_leak_into_other_tasks(keyword_knowledge, query):
    _, sources = await rag.knowledge_block(query)
    assert "prod-perceived-energy" not in {s["source_id"] for s in sources}


@pytest.mark.asyncio
@pytest.mark.parametrize("query", [
    "Compare how rhythm and dynamics shape a groove.",
    "What is musical tension and release?",
    "Explain compressor release at a fixed tempo.",
    "What does spectral energy and RMS tell me about a track?",
    "Write three song titles about musical energy.",
])
@pytest.mark.parametrize("mode", ["keyword", "semantic-fallback"])
async def test_out_of_scope_energy_card_cannot_displace_existing_evidence(query, mode, monkeypatch):
    with_card = rag.KnowledgeBase()
    without_card = rag.KnowledgeBase()
    without_card.chunks = [c for c in without_card.chunks if c.source_id != "prod-perceived-energy"]
    for kb in [with_card, without_card]:
        kb.retrieval_mode = mode
        if mode == "semantic-fallback":
            # Force the established fallback without loading an index/model or
            # touching the persistent embedding cache.
            monkeypatch.setattr(kb, "ensure_index", AsyncMock())
            kb.embed_ready = True
            kb.vectors = np.ones((len(kb.chunks), 2))
            monkeypatch.setattr(kb, "_embed", AsyncMock(side_effect=RuntimeError("synthetic outage")))
    expected = await without_card.search(query)
    actual = await with_card.search(query)
    assert expected, "The boundary fixture must have useful existing evidence"
    assert [(c.source_id, c.title) for c in actual] == [(c.source_id, c.title) for c in expected]


@pytest.mark.asyncio
async def test_semantic_eligible_chunks_keep_their_original_vector_rows(monkeypatch):
    kb = rag.KnowledgeBase()
    kb.retrieval_mode = "semantic"
    kb.chunks = [
        rag.Chunk("Perceived musical energy", "Energy advice", ["energy"], "fixture.md", source_id="prod-perceived-energy"),
        rag.Chunk("Alpha", "Unrelated reference", ["alpha"], "fixture.md", source_id="alpha"),
        rag.Chunk("Beta", "Matching reference", ["beta"], "fixture.md", source_id="beta"),
    ]
    kb.vectors = np.array([[0., 1.], [1., 0.], [0., 1.]])
    kb.embed_ready = True
    monkeypatch.setattr(kb, "ensure_index", AsyncMock())
    monkeypatch.setattr(kb, "_embed", AsyncMock(return_value=np.array([[0., 1.]])))
    hits = await kb.search("Describe mono cancellation", k=1)
    assert [chunk.source_id for chunk in hits] == ["beta"]


@pytest.mark.asyncio
async def test_quoted_and_live_energy_queries_do_not_share_eligibility_cache(keyword_knowledge, monkeypatch):
    live = "Explain perceived musical energy at fixed BPM."
    quoted = '"Explain perceived musical energy at fixed BPM."'
    assert rag.tokenize(live) == rag.tokenize(quoted)
    search = AsyncMock(wraps=keyword_knowledge._search)
    monkeypatch.setattr(keyword_knowledge, "_search", search)
    first = await keyword_knowledge.search(live)
    inert = await keyword_knowledge.search(quoted)
    repeated = await keyword_knowledge.search(live)
    assert "prod-perceived-energy" in {c.source_id for c in first}
    assert "prod-perceived-energy" not in {c.source_id for c in inert}
    assert repeated == first
    assert search.await_count == 2


@pytest.mark.parametrize("prompt, present, absent", [
    ("Explain Ableton Compressor detector EQ with the Device Activator off.",
     "Device-off case:", "Active/audition case:"),
    ("Explain Ableton Compressor detector EQ with zero gain reduction in both states.",
     "Active/normal-monitoring case:", "Device-off case:"),
    ("Explain Ableton Compressor detector EQ with Listen on.",
     "Active/audition case:", "Device-off case:"),
])
def test_detector_cases_follow_supplied_state_without_conflating_it(prompt, present, absent):
    advice = "\n".join(music_guidance(contract_for_request(prompt)))
    assert present in advice and absent not in advice
    assert "say can, not will" in advice


def test_multi_state_detector_comparison_keeps_conditions_distinct():
    prompt = ("Compare Ableton Compressor detector EQ while active, bypassed, "
              "at zero gain reduction in both settings, and with Listen on.")
    advice = "\n".join(music_guidance(contract_for_request(prompt)))
    assert all(case in advice for case in
               ("Device-off case:", "Active/normal-monitoring case:", "Active/audition case:"))
    assert "This is not bypass; keep the device active" in advice
    assert "main Dry/Wet 0% differs from deactivation" in advice
