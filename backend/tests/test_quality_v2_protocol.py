"""Controlled evaluation tests; no inference, website accounts or counters."""
from pathlib import Path
import sys
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from evaluate_quality_v2 import (
    classify_result, create_pcm_fixture, inspect_pcm_fixture,
    request_for_scenario, response_metrics, verify_evidence_isolation, write_new_json,
    collect_stream, browser_response_metrics,
)


def test_only_explicit_audio_scenario_receives_evidence():
    plain = request_for_scenario({"prompt": "Diagnose a pad", "requires_audio": False}, "live-eval-plain", audio_id="unrelated")
    assert plain["audio_analysis_id"] is None
    verify_evidence_isolation(plain, {"audio_evidence": []})
    with pytest.raises(ValueError):
        verify_evidence_isolation(plain, {"audio_evidence": [{"analysis_id": "unrelated"}]})
    audio = request_for_scenario({"prompt": "Report RMS", "requires_audio": True}, "live-eval-audio", audio_id="owned")
    verify_evidence_isolation(audio, {"audio_evidence": [{"analysis_id": "owned"}]})
    with pytest.raises(ValueError):
        request_for_scenario({"prompt": "Report RMS", "requires_audio": True}, "live-eval-audio")


def test_real_pcm_fixture_has_independently_decoded_frozen_truth(tmp_path):
    path = tmp_path / "fixture.wav"
    truth = create_pcm_fixture(path)
    assert truth == inspect_pcm_fixture(path)
    assert (truth["duration_seconds"], truth["sample_rate_hz"], truth["channel_count"]) == (12.5, 44100, 2)
    for channel, rms, peak in zip(truth["channels"], [-18.4, -18.1], [-6.2, -5.9]):
        assert channel["rms_dbfs"] == pytest.approx(rms, abs=.001)
        assert channel["sample_peak_dbfs"] == pytest.approx(peak, abs=.001)
    with pytest.raises(FileExistsError):
        create_pcm_fixture(path)


@pytest.mark.parametrize("quality", ["accepted", "unchecked", "fallback"])
def test_acceptance_and_fallback_are_not_semantic_passes(quality):
    value = classify_result(response={"reply": "Unable to verify.", "quality": {"status": quality}})
    assert value["application_accepted"] and value["semantic"] == "UNREVIEWED"
    assert classify_result(response={"reply": "Unable to verify."}, semantic="FAIL")["semantic"] == "FAIL"


def test_infrastructure_notrun_and_expected_stop_are_distinct():
    assert classify_result()["semantic"] == "NOT_RUN"
    assert classify_result(error="expired_local_certificate")["execution"] == "INFRASTRUCTURE_ERROR"
    value = classify_result(control="STOP_CONFIRMED_NO_SAVE")
    assert value["semantic"] == "NOT_APPLICABLE" and not value["application_accepted"]


def test_current_metric_fields_and_immutable_receipts(tmp_path):
    value = response_metrics({"performance": {"provider_first_content_ms": 123, "first_provider_content_ms": 999},
                              "quality": {"retry_count": 1, "status": "accepted"}})
    assert value["provider_first_content_ms"] == 123 and value["retry_count"] == 1
    path = tmp_path / "run.json"
    write_new_json(path, value)
    with pytest.raises(FileExistsError):
        write_new_json(path, {"different": True})


def test_browser_timings_use_completed_observation_not_precommit_replay_zero():
    stored = {"quality": {"request_id": "a"*32}, "performance": {"persistence_ms": 0}}
    trace = {"outcome": "accepted", "accepted_request_id": "a"*32,
             "backend_ms": {"persistence_ms": 9.5}, "first_accepted_answer_text_visible_ms": 120}
    metrics = browser_response_metrics(stored, trace)
    assert metrics["persistence_ms"] == 9.5 and metrics["first_accepted_text_visible_ms"] == 120
    assert stored["performance"]["persistence_ms"] == 0  # Raw receipt unchanged.
    trace["backend_ms"] = {}
    assert browser_response_metrics(stored, trace)["persistence_ms"] is None


@pytest.mark.parametrize("outcome,identifier", [("cancelled", "a"*32), ("accepted", "b"*32)])
def test_unaccepted_or_mismatched_browser_observation_is_not_a_timing_pass(outcome, identifier):
    with pytest.raises(ValueError):
        browser_response_metrics({"quality": {"request_id": "a"*32}},
            {"outcome": outcome, "accepted_request_id": identifier})


def test_transport_uses_actual_header_and_quality_correlation_fields():
    import httpx
    import json
    from contextlib import contextmanager
    class Client:
        @contextmanager
        def stream(self, *args, **kwargs):
            yield httpx.Response(200, headers={"X-Roro-Request-ID": "a"*32}, text="\n".join([
                json.dumps({"type": "delta", "text": "Complete."}),
                json.dumps({"type": "done", "response": {"reply": "Complete.", "quality": {"request_id": "a"*32,"status":"unchecked","retry_count":1},"performance":{"provider_first_content_ms":123}}})]))
    result = collect_stream(Client(), {"message": "Synthetic"})
    assert result["request_id"] == "a"*32
    assert result["first_delta_ms"] is not None
    assert classify_result(response=result["response"])["semantic"] == "UNREVIEWED"
    assert response_metrics(result["response"])["retry_count"] == 1


def test_transport_retains_typed_failure_without_calling_it_a_pass():
    import httpx
    import json
    from contextlib import contextmanager
    class Client:
        @contextmanager
        def stream(self, *args, **kwargs):
            yield httpx.Response(200, text=json.dumps({"type":"error","code":"response_constraint_failed","request_id":"b"*32,"retry_count":1}))
    result = collect_stream(Client(), {})
    assert result["request_id"] == "b"*32 and "response" not in result
    assert result["events"][-1]["retry_count"] == 1


@pytest.mark.asyncio
async def test_provider_capture_is_actual_outbound_payload_not_reconstructed_history(tmp_path, monkeypatch):
    import copy
    import json
    import httpx
    from app.config import Settings
    from app.schemas import CreativeProfile
    from app.services.memory import Session
    from app.services.chat import MLXProvider
    posted = []
    def respond(request):
        posted.append(json.loads(request.content))
        return httpx.Response(200, text='data: {"choices":[{"delta":{"content":"Complete."},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: client(transport=httpx.MockTransport(respond), **kw))
    directory = tmp_path / "private"
    directory.mkdir(mode=0o700)
    settings = Settings(env="evaluation", evaluation_capture_dir=str(directory))
    session = Session(CreativeProfile(role="dj"))
    session.messages = [{"role": "user", "content": "This is deliberately different from the frozen wire."}]
    session._evaluation_capture = {"session_id": "live-eval-v2-wire", "request_id": "a"*32, "attempt": 1, "revision": 0}
    wire = [{"role": "system", "content": "Actual selected evidence."}, {"role": "user", "content": "Actual original task and quoted rejected candidate."}]
    provider = MLXProvider(settings)
    provider._fixed_payload = {"model": "default_model", "messages": copy.deepcopy(wire), "stream": True, "temperature": .3, "max_tokens": 500}
    assert "".join([piece async for piece in provider.stream(session, "ignored")]) == "Complete."
    capture = json.loads(next((directory / "provider-prompts").glob("*provider-prompt.json")).read_text())
    assert capture["messages"] == posted[0]["messages"] == wire
    assert capture["attempt"] == 1 and capture["audio_evidence"] == []
    assert "deliberately different" not in str(capture["messages"])
