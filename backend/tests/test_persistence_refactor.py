import pytest
from unittest.mock import AsyncMock
from sqlalchemy.orm import sessionmaker
from app.db.base import Base
from app.db.session import build_engine
from app.repositories.session_repository import SessionRepository
from app.schemas import ChatRequest, CreativeRole
from app.config import Settings
from app.services.chat_orchestrator import ChatOrchestrator
from app.services.exceptions import ProviderError, SessionConflictError

@pytest.fixture
def repository(tmp_path):
    engine = build_engine(f"sqlite:///{tmp_path / 'test.db'}")
    Base.metadata.create_all(engine)
    yield SessionRepository(sessionmaker(engine, expire_on_commit=False))
    engine.dispose()

def test_persistence_and_delete(repository):
    repository.get_or_create_session("test-session", CreativeRole.DJ)
    repository.add_message("test-session", "user", "hello")
    other = SessionRepository(repository.session_factory)
    assert other.get_session_with_messages("test-session")["messages"] == [{"role":"user", "content":"hello", "sources": [], "tool_evidence": []}]
    assert other.delete_session("test-session")
    assert not other.delete_session("test-session")

@pytest.mark.asyncio
@pytest.mark.parametrize("web_failure,kb_failure", [(False,False),(True,False),(False,True)])
async def test_orchestration(repository, monkeypatch, web_failure, kb_failure):
    import app.services.chat_orchestrator as module
    monkeypatch.setattr(module, "web_enabled", lambda: True)
    monkeypatch.setattr(module, "needs_web", lambda _: True)
    from app.services.search_providers import RetrievalReport
    monkeypatch.setattr(module, "retrieve_web", AsyncMock(side_effect=RuntimeError("offline") if web_failure else None,
        return_value=RetrievalReport([], "fixture", "empty", True, "miss", 0, 0, 0, 0, None, {})))
    monkeypatch.setattr(module, "knowledge_block", AsyncMock(side_effect=RuntimeError("offline") if kb_failure else None, return_value=("", [])))
    service=ChatOrchestrator(Settings(model_provider="fallback"), repository)
    result=await service.handle_chat(ChatRequest(session_id="test-session", role="producer", message="Make a 124 BPM house beat"))
    assert result.provider == "evidence"
    assert result.quality.status == "fallback"
    assert result.profile.preferences["bpm"] == "124"
    assert len(repository.get_session_with_messages("test-session")["messages"]) == 2

@pytest.mark.asyncio
async def test_provider_failure_is_atomic(repository, monkeypatch):
    import app.services.chat_orchestrator as module
    monkeypatch.setattr(module, "knowledge_block", AsyncMock(return_value=("", [])))
    class Broken:
        name="broken"
        complete=AsyncMock(side_effect=ProviderError("offline"))
    monkeypatch.setattr(module, "get_provider", lambda _: Broken())
    with pytest.raises(ProviderError):
        await ChatOrchestrator(Settings(), repository).handle_chat(ChatRequest(session_id="test-session", message="Explain contrast in a melody.", web=False))
    assert repository.get_session_with_messages("test-session")["messages"] == []

def test_stale_turn_rejected(repository):
    runtime, version=repository.load_runtime("test-session", CreativeRole.DJ)
    repository.save_turn("test-session", runtime, "hello", "hi", version)
    with pytest.raises(SessionConflictError):
        repository.save_turn("test-session", runtime, "hello", "hi", version)
    assert len(repository.get_session_with_messages("test-session")["messages"]) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("reply,expected", [
    ("What mood do you want?", []),
    ("This factual explanation uses [KB3].", ["[KB3]"]),
    ("An unknown marker [KB99] is not a source.", []),
])
async def test_chat_returns_only_cited_knowledge(repository, monkeypatch, reply, expected):
    import app.services.chat_orchestrator as module
    sources = [
        {"title": title, "url": None, "kind": "knowledge", "marker": f"[KB{i}]"}
        for i, title in enumerate(["Streaming era", "Time signatures", "Disco"], 1)
    ]
    monkeypatch.setattr(module, "knowledge_block", AsyncMock(return_value=("retrieved excerpts", sources)))

    class Provider:
        name = "test"
        complete = AsyncMock(return_value=reply)

    monkeypatch.setattr(module, "get_provider", lambda _: Provider())
    result = await ChatOrchestrator(Settings(), repository).handle_chat(
        ChatRequest(session_id="citation-session", message="Explain this music topic", web=False)
    )
    assert result.reply == reply
    assert [source.marker for source in result.sources] == expected
    saved = repository.get_session_with_messages("citation-session")
    assert saved["messages"][1]["sources"] == [source.model_dump(mode="json") for source in result.sources]
    if expected:
        assert result.sources[0].title == "Disco"
