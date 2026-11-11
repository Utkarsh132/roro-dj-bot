"""The upgraded filter chain remains supplied state, never audio evidence."""
import json
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.config import Settings
from app.main import app, get_orchestrator
from app.schemas import StudioContext
from app.services.chat import describe_studio
from app.services.chat_orchestrator import ChatOrchestrator
from app.services.studio_router import standalone_studio_request, try_studio_state


def state(**updates):
    bands = [dict(frequency_hz=f, gain_db=0, q=1.1, type="peaking")
             for f in (60, 120, 250, 500, 1000, 2000, 4000, 8000)]
    bands[0].update(gain_db=-3.25, q=2.7)
    return StudioContext(filename="synthetic.wav", eq_db={"60": 12},
                         eq_bands=bands, eq_bypassed=False, **updates)


def test_ordered_chain_overrides_legacy_map_and_retains_per_band_q():
    current = state()
    reply = try_studio_state("Is the 60 Hz band cut or boosted?", current)
    assert "3.25 dB cut" in reply and "12" not in reply
    effect = try_studio_state("What does the EQ setting at 60 Hz do?", current)
    assert "-3.25 dB" in effect and "Q is 2.7" in effect
    assert "Q 2.7" in try_studio_state("What is the Q at 60 Hz?", current)


def test_bypass_reports_stored_gain_without_claiming_it_is_applied():
    current = state().model_copy(update={"eq_bypassed": True})
    for task in ("Is the 60 Hz band cut or boosted?", "What does the EQ setting at 60 Hz do?"):
        answer = try_studio_state(task, current)
        assert "-3.25" in answer and "not" in answer and "bypass is on" in answer
    reply = try_studio_state("Is EQ bypass on?", current)
    assert "retained but not applied" in reply


def test_duplicate_centres_do_not_collapse_to_a_frequency_dictionary():
    current = state()
    current.eq_bands[1].frequency_hz = 60
    current.eq_bands[1].gain_db = 1.5
    answer = try_studio_state("Is the 60 Hz band cut or boosted?", current)
    assert "Band 1" in answer and "Band 2" in answer and "+1.5" in answer
    assert "Q 2.7" in try_studio_state("What is the Q at 60 Hz?", current)
    effect = try_studio_state("What does the EQ setting at 60 Hz do?", current)
    assert "whole chain" in effect


def test_compound_control_read_does_not_drop_the_gain_subtask():
    current = state(output_gain_db=-6)
    answer = try_studio_state("What is the output trim, Q and gain at 60 Hz?", current)
    assert "-6 dB" in answer and "Q 2.7" in answer and "-3.25 dB stored gain" in answer


@pytest.mark.parametrize("task", [
    "What is my 1700 Hz EQ gain and Q? Don’t browse online.",
    "What is the gain and Q at 1.7 kHz?",
    "Read the 1700 Hz filter gain and Q.",
    "Show the Q and gain for the 1.7 kHz filter.",
    "What are band 5 gain and Q?",
    "Report Q and gain for band #5 at 1700 Hz.",
])
def test_compound_gain_and_q_read_is_independent_of_field_order(task):
    current = state()
    current.eq_bands[4].frequency_hz = 1700
    current.eq_bands[4].gain_db = -1.75
    current.eq_bands[4].q = 2.4
    assert standalone_studio_request(task)
    answer = try_studio_state(task, current)
    assert "Q 2.4" in answer and "-1.75 dB stored gain" in answer
    assert "verify" not in answer.casefold() and "synthetic.wav" not in answer


@pytest.mark.parametrize("task", ["What is my 1700 Hz Q?", "What is the Q at 1.7 kHz?"])
def test_q_only_frequency_read_does_not_add_an_unrequested_gain(task):
    current = StudioContext(filename="legacy.wav", eq_db={"1700": -1.75}, eq_q=2.4)
    answer = try_studio_state(task, current)
    assert "Q 2.4" in answer and "stored gain" not in answer


@pytest.mark.parametrize("q", [None, 0.8, 4.6])
def test_legacy_compound_read_reports_missing_or_supplied_q_truthfully(q):
    current = StudioContext(filename="legacy.wav", eq_db={"1700": -1.75}, eq_q=q)
    answer = try_studio_state("What is the 1.7 kHz gain and Q?", current)
    assert "-1.75 dB stored gain" in answer
    assert ("Q was not supplied" in answer) if q is None else (f"Q {q:g}" in answer)


def test_compound_q_read_disambiguates_duplicate_frequencies_without_losing_fields():
    current = state()
    current.eq_bands[1].frequency_hz = 60
    current.eq_bands[1].q = 0.8
    current.eq_bands[1].gain_db = 1.5
    answer = try_studio_state("What are the 60 Hz gains and Q?", current)
    assert "Band 1 at 60 Hz: Q 2.7" in answer and "Band 1 at 60 Hz: -3.25 dB stored gain" in answer
    assert "Band 2 at 60 Hz: Q 0.8" in answer and "Band 2 at 60 Hz: +1.5 dB stored gain" in answer


def test_missing_frequency_control_does_not_invent_q_or_gain():
    answer = try_studio_state("What is the 1700 Hz gain and Q?", StudioContext(filename="legacy.wav"))
    assert answer == "No 1700 Hz filter control was supplied."


@pytest.mark.parametrize("suffix", [
    "How should I change it?", "Search the latest sampler release.",
    "Compare this with another filter.",
])
def test_compound_q_read_keeps_advice_and_public_or_mixed_tasks_out_of_direct_scope(suffix):
    task = "What is the 60 Hz EQ gain and Q? " + suffix
    assert not standalone_studio_request(task)


def test_quoted_q_question_remains_material_and_effect_question_keeps_effect_scope():
    assert not standalone_studio_request('Critique this quote: "What is my 60 Hz EQ gain and Q?"')
    answer = try_studio_state("Explain the EQ filter response at 60 Hz.", state())
    assert "Q is 2.7" in answer and "bandwidth" in answer and "stored gain" not in answer


def test_numbered_band_compound_read_retains_gain_q_and_bypass():
    current = state().model_copy(update={"eq_bypassed": True})
    current.eq_bands[4].gain_db = 6
    current.eq_bands[4].q = 3.2
    answer = try_studio_state(
        "What are my current band 5 gain and Q, and is EQ bypassed? Read only the Studio controls.", current)
    assert "Band 5 at 1000 Hz: Q 3.2" in answer
    assert "Band 5 at 1000 Hz: +6 dB stored gain" in answer
    assert "retained but not applied" in answer


@pytest.mark.parametrize("task", ["What is band 9 gain and Q?", "What is band 0 gain?"])
def test_unknown_band_index_does_not_guess_a_control(task):
    assert "No band" in try_studio_state(task, state())


def test_legacy_map_does_not_imply_an_ordered_band_index():
    current = StudioContext(filename="legacy.wav", eq_db={"1000": 6})
    assert "no ordered filter chain" in try_studio_state("What is band 5 gain and Q?", current)


def test_compound_changed_band_summary_includes_controls_and_evidence_limits():
    current = state(output_gain_db=-2)
    current.eq_bands[5].gain_db = 2
    answer = try_studio_state("Report my supplied EQ: changed bands, their gains and Q, and output trim. What does this establish about the audio?", current)
    assert "Band 1 at 60 Hz: -3.25 dB" in answer and "Q 2.7" in answer
    assert "Band 6 at 2000 Hz: +2 dB" in answer and "Q 1.1" in answer
    assert "-2 dB" in answer and "do not measure audio" in answer
    assert "Band 2" not in answer


def test_changed_band_summary_reports_a_flat_chain_without_inventing_a_cut():
    current = state(output_gain_db=0)
    current.eq_bands[0].gain_db = 0
    answer = try_studio_state("Report my EQ: which bands are changed, their Q and output trim?", current)
    assert "All eight stored band gains are 0 dB" in answer


@pytest.mark.parametrize("task,field,value,expected", [
    ("What is the output trim?", "output_gain_db", -6, "-6 dB"),
    ("What is the playback volume?", "playback_volume", .5, "50%"),
])
def test_trim_and_volume_are_not_measured_levels(task, field, value, expected):
    current = state(**{field: value})
    assert standalone_studio_request(task)
    answer = try_studio_state(task, current)
    assert expected in answer
    assert "not a measured" in answer if field == "output_gain_db" else "separate from output trim" in answer


@pytest.mark.parametrize("count", [0, 1, 7, 9, 100])
def test_optional_new_chain_has_exactly_eight_bands(count):
    with pytest.raises(ValidationError):
        StudioContext(filename="", eq_bands=[dict(frequency_hz=60, gain_db=0, q=1.1)] * count)


@pytest.mark.parametrize("field,value", [("q", 0), ("q", float("nan")), ("gain_db", float("inf")),
                                         ("gain_db", 13), ("frequency_hz", 0), ("frequency_hz", 21000)])
def test_new_controls_are_finite_and_bounded(field, value):
    data = state().model_dump()
    data["eq_bands"][0][field] = value
    with pytest.raises(ValidationError):
        StudioContext.model_validate(data)


def test_prompt_includes_chain_bypass_trim_volume_and_evidence_boundary():
    current = state(output_gain_db=-6, playback_volume=.5, eq_sample_rate_hz=48000)
    description = describe_studio(current)
    assert all(f"band {index}" in description for index in range(1, 9))
    assert "Q2.7" in description and "-6 dB" in description and "50%" in description
    assert "not source measurements" in description and "48000 Hz" in description
    assert "60Hz +12" not in description


@pytest.mark.parametrize("streaming", [False, True])
def test_current_q_read_uses_shared_acceptance_and_persists_without_model_or_web(
        isolated_api_storage, monkeypatch, streaming):
    import app.services.chat_orchestrator as module
    search = AsyncMock(side_effect=AssertionError("No search for supplied Q"))
    monkeypatch.setattr(module, "retrieve_web", search)
    monkeypatch.setattr(module, "get_provider", lambda _: (_ for _ in ()).throw(AssertionError("No inference")))
    runner = ChatOrchestrator(Settings(model_provider="fallback"), isolated_api_storage)
    app.dependency_overrides[get_orchestrator] = lambda: runner
    try:
        with TestClient(app) as client:
            response = client.post("/api/v1/chat" + ("/stream" if streaming else ""), json={
                "session_id": "upgraded-eq-fixture", "message": "What is the Q at 60 Hz?",
                "studio": state().model_dump(), "web": True})
        assert response.status_code == 200
        answer = json.loads(response.text.splitlines()[-1])["response"] if streaming else response.json()
        assert answer["provider"] == "studio" and "Q 2.7" in answer["reply"]
        assert answer["performance"]["initial_generation_ms"] == 0
        messages = isolated_api_storage.get_session_with_messages("upgraded-eq-fixture")["messages"]
        assert len(messages) == 2 and messages[-1]["content"] == answer["reply"]
        search.assert_not_awaited()
    finally:
        app.dependency_overrides.pop(get_orchestrator, None)


@pytest.mark.parametrize("streaming", [False, True])
@pytest.mark.parametrize("legacy_q", [False, True])
def test_both_endpoints_persist_complete_compound_control_read_once(
        isolated_api_storage, monkeypatch, streaming, legacy_q):
    import app.services.chat_orchestrator as module
    search = AsyncMock(side_effect=AssertionError("No lookup for supplied gain and Q"))
    monkeypatch.setattr(module, "retrieve_web", search)
    monkeypatch.setattr(module, "get_provider", lambda _: (_ for _ in ()).throw(AssertionError("No inference")))
    runner = ChatOrchestrator(Settings(model_provider="fallback"), isolated_api_storage)
    save = Mock(wraps=isolated_api_storage.save_turn)
    monkeypatch.setattr(isolated_api_storage, "save_turn", save)
    app.dependency_overrides[get_orchestrator] = lambda: runner
    current = StudioContext(filename="legacy.wav", eq_db={"1700": -1.75}) if legacy_q else state()
    if not legacy_q:
        current.eq_bands[4].frequency_hz = 1700
        current.eq_bands[4].gain_db = -1.75
        current.eq_bands[4].q = 2.4
    try:
        with TestClient(app) as client:
            response = client.post("/api/v1/chat" + ("/stream" if streaming else ""), json={
                "session_id": "compound-q-fresh", "message": "What is my 1.7 kHz EQ gain and Q? Do not browse online.",
                "studio": current.model_dump(), "web": True})
        assert response.status_code == 200
        answer = json.loads(response.text.splitlines()[-1])["response"] if streaming else response.json()
        assert answer["provider"] == "studio" and "-1.75 dB stored gain" in answer["reply"]
        assert ("Q was not supplied" in answer["reply"]) if legacy_q else ("Q 2.4" in answer["reply"])
        assert answer["performance"]["initial_generation_ms"] == 0
        assert answer["quality"]["retry_count"] == 0 and "web_grounding" not in answer["quality"]["rule_ids"]
        messages = isolated_api_storage.get_session_with_messages("compound-q-fresh")["messages"]
        assert len(messages) == 2 and messages[-1]["content"] == answer["reply"]
        assert save.call_count == 1
        search.assert_not_awaited()
    finally:
        app.dependency_overrides.pop(get_orchestrator, None)
