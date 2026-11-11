from enum import StrEnum

from pydantic import BaseModel, Field, field_validator, model_validator
from typing import Literal
from uuid import UUID

from app.theory_evidence_models import TheoryResult
from app.audio_evidence_models import AudioMeasurements


class CreativeRole(StrEnum):
    DJ = "dj"
    SINGER = "singer"
    PRODUCER = "producer"
    MUSICIAN = "musician"
    GENERAL = "general"


class StudioEqBand(BaseModel):
    """A supplied filter control, never a measurement of the source audio."""

    frequency_hz: float = Field(ge=20, le=20000, allow_inf_nan=False)
    gain_db: float = Field(ge=-12, le=12, allow_inf_nan=False)
    q: float = Field(ge=0.1, le=30, allow_inf_nan=False)
    type: Literal["peaking"] = "peaking"


class StudioContext(BaseModel):
    filename: str = Field(max_length=300)
    metrics: "AudioMetrics | None" = None
    eq_db: dict[str, float] = {}
    # Optional client-supplied controls, not a measured audio response. Older
    # clients omit these rather than having a filter type guessed for them.
    eq_filter_type: Literal["peaking", "lowshelf", "highshelf"] | None = None
    eq_q: float | None = Field(default=None, gt=0, le=100, allow_inf_nan=False)
    # The full ordered chain is authoritative when supplied. Frequencies may
    # coincide; the legacy frequency map cannot represent that valid case.
    eq_bands: list[StudioEqBand] | None = Field(default=None, min_length=8, max_length=8)
    eq_bypassed: bool | None = None
    output_gain_db: float | None = Field(default=None, ge=-24, le=12, allow_inf_nan=False)
    playback_volume: float | None = Field(default=None, ge=0, le=1, allow_inf_nan=False)
    eq_sample_rate_hz: float | None = Field(default=None, ge=8000, le=384000, allow_inf_nan=False)
    playing: bool = False
    position_seconds: float = 0


class WebSource(BaseModel):
    title: str
    source_id: str | None = None
    url: str | None = None
    kind: str = "web"
    marker: str | None = None
    publisher: str | None = None
    published_at: str | None = None
    publication_date_source: str | None = None
    retrieved_at: str | None = None
    verification_status: str | None = None
    source_excerpt: str | None = None
    provider: str | None = None
    source_kind: str | None = None
    search_excerpt: str | None = None
    page_excerpt: str | None = None
    page_status: str | None = None
    page_checked_at: str | None = None
    search_retrieved_at: str | None = None
    modified_at: str | None = None
    modification_date_source: str | None = None
    event_at: str | None = None
    event_date_source: str | None = None
    license: str | None = None
    license_url: str | None = None
    provenance: dict | None = None


class TurnInstruction(BaseModel):
    id: UUID
    text: str = Field(min_length=1, max_length=8000)

    @field_validator("text")
    @classmethod
    def nonblank_text(cls, value):
        if not value.strip():
            raise ValueError("An instruction must contain text")
        return value


class InstructionUpdate(BaseModel):
    session_id: str = Field(min_length=3, max_length=100)
    instruction_id: UUID
    text: str = Field(min_length=1, max_length=8000)
    after_sequence: int = Field(ge=0, le=16)


class TurnCancel(BaseModel):
    session_id: str = Field(min_length=3, max_length=100)


class ChatRequest(BaseModel):
    session_id: str = Field(min_length=3, max_length=100)
    message: str = Field(min_length=1, max_length=8000)
    role: CreativeRole = CreativeRole.GENERAL
    studio: StudioContext | None = None
    web: bool = True
    client_turn_id: UUID | None = None
    audio_analysis_id: str | None = None
    steerable: bool = False
    instructions: list[TurnInstruction] = Field(default_factory=list, max_length=16)

    @model_validator(mode="after")
    def bounded_logical_turn(self):
        if self.steerable and self.client_turn_id is None:
            raise ValueError("A steerable turn requires an idempotency key")
        if self.instructions and not self.steerable:
            raise ValueError("Instructions require a steerable turn")
        if len({item.id for item in self.instructions}) != len(self.instructions):
            raise ValueError("Instruction IDs must be unique")
        if len(self.message) + sum(len(item.text) for item in self.instructions) > 8000:
            raise ValueError("The complete request exceeds 8000 characters")
        return self

    @property
    def effective_message(self) -> str:
        return self.message + "".join(
            f"\n\nAdditional instruction {index}:\n{item.text}"
            for index, item in enumerate(self.instructions, 1))

    @field_validator("audio_analysis_id")
    @classmethod
    def valid_analysis_id(cls, value):
        return str(UUID(value)) if value is not None else None


class GuidedState(BaseModel):
    active_task: str | None = None
    pending_question: str | None = None
    answered_questions: list[str] = Field(default_factory=list)
    deferred_questions: list[str] = Field(default_factory=list)
    facts: dict[str, str] = Field(default_factory=dict)
    lyric_permission: bool = False


class ResponseQuality(BaseModel):
    status: Literal["accepted", "corrected", "unchecked", "fallback"]
    retry_count: int = 0
    continuation_count: int = Field(default=0, ge=0, le=1)
    rule_ids: list[str] = Field(default_factory=list)
    advisory_ids: list[str] = Field(default_factory=list)
    retry_reason_ids: list[str] = Field(default_factory=list)
    buffered: bool = False
    request_id: str | None = None


class CreativeProfile(BaseModel):
    role: CreativeRole
    genres: list[str] = []
    goals: list[str] = []
    preferences: dict[str, str] = {}
    guided_state: GuidedState = Field(default_factory=GuidedState)


class RetrievalMetadata(BaseModel):
    provider: str
    attempted: bool
    status: str
    cache_status: str
    result_count: int = 0
    verified_count: int = 0
    used_source_count: int = 0
    failure_category: str | None = None
    verification_outcomes: dict[str, int] = Field(default_factory=dict)


class ComponentContribution(BaseModel):
    component_id: str
    version: str
    role: str
    evidence_ids: list[str] = Field(default_factory=list)


class ChatResponse(BaseModel):
    session_id: str
    reply: str
    role: CreativeRole
    profile: CreativeProfile
    provider: str
    suggested_actions: list[str]
    original_request: str | None = None
    instructions: list[TurnInstruction] = Field(default_factory=list)
    sources: list[WebSource] = []
    quality: ResponseQuality | None = None
    performance: dict[str, float | int] = Field(default_factory=dict)
    pronunciation: dict | None = None
    tool_evidence: list[TheoryResult] = Field(default_factory=list)
    retrieval: RetrievalMetadata | None = None
    components: list[ComponentContribution] = Field(default_factory=list)
    audio_evidence: list["AudioEvidence"] = Field(default_factory=list)


class AudioMetrics(BaseModel):
    duration_seconds: float
    sample_rate_hz: int
    bpm: float | None
    key_estimate: str | None
    rms_dbfs: float
    peak_dbfs: float
    clipping_percent: float
    silence_percent: float
    spectral_centroid_hz: float | None
    bpm_confidence: Literal["low", "moderate", "not_assessed"] = "not_assessed"
    key_confidence: Literal["low", "moderate", "not_assessed"] = "not_assessed"
    analysis_notes: list[str] = Field(default_factory=list)


class AudioAnalysisResponse(BaseModel):
    filename: str
    metrics: AudioMetrics
    warnings: list[str]
    suggestions: list[str]
    provider: str = "dsp"
    analysis_id: str | None = None
    analysis_version: str = "dsp-bands-v1"
    created_at: str | None = None
    expires_at: str | None = None
    status: Literal["succeeded"] = "succeeded"
    measurements: AudioMeasurements | None = None


class AudioEvidence(AudioAnalysisResponse):
    analysis_id: str
    created_at: str
    expires_at: str
    measurements: AudioMeasurements
    asset_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    limitations: list[str] = Field(default_factory=list)


StudioContext.model_rebuild()
ChatRequest.model_rebuild()
ChatResponse.model_rebuild()
