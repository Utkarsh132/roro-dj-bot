"""Additive, JSON-safe evidence shared by API responses and stored messages."""
from typing import Literal

from pydantic import BaseModel, Field, JsonValue


class TheoryResult(BaseModel):
    id: str
    operation: Literal["chord_tones", "scale_notes", "chord_membership", "duration"]
    inputs: dict[str, JsonValue] = Field(default_factory=dict)
    output: dict[str, JsonValue] = Field(default_factory=dict)
    units: dict[str, str] = Field(default_factory=dict)
    assumptions: list[str] = Field(default_factory=list)
    supported_scope: str
    tool_version: str = "rorodj-theory/1"
    status: Literal["success", "unsupported", "clarification_needed"]
    display: str
    clarification: str | None = None
