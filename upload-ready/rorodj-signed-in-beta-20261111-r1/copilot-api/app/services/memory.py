from dataclasses import dataclass, field

from app.schemas import CreativeProfile
from app.theory_evidence_models import TheoryResult


@dataclass
class Session:
    profile: CreativeProfile
    messages: list[dict[str, str]] = field(default_factory=list)
    studio: object | None = None
    web_block: str = ""
    kb_block: str = ""
    kb_sources: list[dict[str, str | None]] = field(default_factory=list)
    plan_block: str = ""
    response_contract_block: str = ""
    pronunciation_evidence: dict | None = None
    tool_evidence: list[TheoryResult] = field(default_factory=list)
    theory_ms: float = 0
    retrieval: dict | None = None
    web_required: bool = False
    application_facts: str = ""
    audio_evidence: list = field(default_factory=list)
    component_contributions: list[dict] = field(default_factory=list)
