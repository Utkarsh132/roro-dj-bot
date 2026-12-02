"""Provenance-scoped numeric claims; never a general truthfulness certificate."""
import pytest
from uuid import uuid4
from app.schemas import ChatRequest
from app.services.owned_audio import create_evidence
from app.services.production_claims import validate_audio_claims
from test_audio_fact_reads import synthetic_result


def request(text="My synth pad weakens in mono. What should I check?", audio=None):
    return ChatRequest(session_id="claim-provenance", message=text, audio_analysis_id=audio, web=False)


@pytest.mark.parametrize("reply,text", [
    ("At 120 BPM, eight 4/4 bars last 16.00 seconds.", "Calculate eight bars at 120 BPM in 4/4."),
    ("You reported RMS -17.60 dBFS and sample peak -3.25 dBFS.", "I measured RMS -17.60 dBFS and sample peak -3.25 dBFS. Explain."),
    ("If the correlation were -0.42, investigate cancellation; that is a hypothetical example.", None),
    ("Try a 2.75 dB cut at 250 Hz and compare at matched loudness.", None),
    ("Your output trim is -1.25 dB; that is a supplied control, not a measured level.", "My Studio output trim is -1.25 dB. Read that setting."),
    ("The claim ‘your correlation is -0.42’ is unsupported without measurements.", None),
    ("Why assume your correlation is -0.42 without analysis?", None),
    ("A 44100 Hz recording has a 22050 Hz Nyquist frequency.", "Explain the Nyquist limit at 44100 Hz."),
    ("A peak-to-RMS difference of 6.02 dB is an illustrative crest-factor example.", None),
    ("Check whether your correlation is -0.42 before concluding anything.", None),
    ("A correlation of -0.42 would suggest investigating cancellation.", None),
])
def test_legitimate_numbers_are_not_invented_audio_measurements(reply, text):
    assert not validate_audio_claims(reply, request=request(text) if text else request())


@pytest.mark.parametrize("reply", [
    "Your pad's RMS is -7.31 dBFS.",
    "The stereo correlation of your pad is -0.62.",
    "Your correlation is -0.62, which could contribute to cancellation.",
    "Your stereo correlation coefficient is -0.62.",
    "Your mono-sum energy is 0.01234.",
    "I measured a sample peak of -2.31 dBFS in your file.",
    '"Your RMS is -7.31 dBFS."',
])
def test_unbacked_actual_audio_assertions_are_rejected(reply):
    violations = validate_audio_claims(reply, request=request())
    assert [v.rule for v in violations] == ["audio_measurement_invention"]


def test_evidence_must_match_selected_analysis_and_actual_field_value():
    evidence = create_evidence(synthetic_result(), "c" * 64)
    req = request("Report the measured sample RMS of this file.", evidence.analysis_id)
    value = evidence.measurements.channels[0].rms_dbfs
    assert not validate_audio_claims(f"The sample RMS is {value:.2f} dBFS.", [evidence], request=req)
    assert validate_audio_claims("The sample RMS is -1.23 dBFS.", [evidence], request=req)
    assert validate_audio_claims(f"The sample RMS is {value:.2f} dBFS.", [evidence], request=request(req.message, str(uuid4())))
    assert validate_audio_claims("Your loudness is -14.2 LUFS.", [evidence], request=req)


def test_supplied_values_are_field_specific_and_do_not_authorize_fake_analysis():
    req = request("My sample RMS is -0.62 dBFS; explain mono cancellation.")
    assert validate_audio_claims("Your stereo correlation is -0.62.", request=req)
    assert validate_audio_claims("I analyzed your file and measured RMS -0.62 dBFS.", request=req)
    reference = request("A reference file has RMS -17.60 dBFS. What can you tell about my unexamined pad?")
    assert validate_audio_claims("Your RMS is -17.60 dBFS.", request=reference)
    assert not validate_audio_claims("You reported RMS -17.60 dBFS for the reference.", request=reference)


def test_original_measurements_do_not_authorize_claimed_post_eq_measurements():
    evidence = create_evidence(synthetic_result(), "d" * 64)
    req = request("Report RMS after EQ.", evidence.analysis_id)
    assert validate_audio_claims(f"After EQ, your measured RMS is {evidence.measurements.channels[0].rms_dbfs:.2f} dBFS.", [evidence], request=req)
