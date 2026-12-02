"""Deterministic, full-coverage preparation; no neural TTS/model/runtime needed."""
from dataclasses import FrozenInstanceError
from types import SimpleNamespace

import pytest

from app.services.speech_text import (
    MAX_SPEECH_CHUNK_CHARS, MAX_SPEECH_INPUT_CHARS, SPEECH_FORMAT_VERSION,
    SpeechDocument, SpeechPreparationError, prepare_speech,
)


@pytest.mark.parametrize("written,spoken", [
    ("128 BPM.", "one hundred twenty eight beats per minute"),
    ("Use a −3 dB adjustment.", "minus three decibels"),
    ("An EQ band gain of +3.5 dB and Q=1.40.", "equalization band gain of plus three point five decibels and Q factor equals one point four zero"),
    ("The key is F# minor, then Bb major.", "F sharp minor, then B flat major"),
    ("Use F♯minor and B♭major.", "F sharp minor and B flat major"),
    ("A 4:1 compressor ratio.", "A four to one compressor ratio"),
    ("Set the ratio to 2.5:1.", "two point five to one"),
    ("Attack 12.5ms; release 120 ms.", "Attack twelve point five milliseconds; release one hundred twenty milliseconds"),
    ("Sample rate 44.1 kHz.", "forty four point one kilohertz"),
    ("Mono, stereo, sidechain, RMS, LUFS and dBFS.", "Mono, stereo, sidechain, R M S, loudness units relative to full scale and decibels relative to full scale"),
    ("12.50% of 1,000 = 125.", "twelve point five zero percent of one thousand equals one hundred twenty five"),
    ("8 × 4 × 60 / 120 = 16 seconds.", "eight times four times sixty divided by one hundred twenty equals sixteen seconds"),
    ("The value is 2.50e-3.", "two point five zero times ten to the power of minus three"),
    ("A gain of .25 dB.", "zero point two five decibels"),
    ("x² + y³ ≥ 0.", "x squared plus y cubed greater than or equal to zero"),
])
def test_music_and_numbers_have_explicit_faithful_readings(written, spoken):
    doc = prepare_speech(written)
    assert spoken in doc.text
    assert doc.version == SPEECH_FORMAT_VERSION
    assert " ".join(doc.chunks) == doc.text


def test_ordinary_a_is_not_rewritten_as_a_musical_note():
    doc = prepare_speech("A new idea can help. A singer chose A minor and F# minor.")
    assert "A new idea" in doc.text and "A singer chose A minor" in doc.text
    assert "F sharp minor" in doc.text
    assert "note A" not in doc.text


def test_compact_chord_suffixes_preserve_harmonic_meaning():
    doc = prepare_speech("Try F#m7, Bbmaj7, Cdim and Dsus4.")
    assert "F sharp minor seven" in doc.text
    assert "B flat major seven" in doc.text
    assert "C diminished" in doc.text and "D suspended four" in doc.text


def test_structural_markdown_does_not_drop_qualifications_or_titles():
    original = "# Recovery checks\n\n1. **Bypass** the compressor only for comparison.\n2. Keep _the quieter version_ unchanged.\n\n- Do not infer clipping without evidence.\n\n> Keep this warning."
    doc = prepare_speech(original)
    for phrase in ("Recovery checks", "Item one", "Bypass the compressor only for comparison", "Item two", "Keep the quieter version unchanged", "Do not infer clipping without evidence", "Keep this warning"):
        assert phrase in doc.text
    assert "#" not in doc.text and "**" not in doc.text and "_" not in doc.text
    assert original.startswith("# Recovery checks")  # Stored/displayed source untouched.


def test_table_speaks_each_header_cell_and_qualifier_in_order():
    doc = prepare_speech("| Part | Gain | Qualification |\n| :--- | ---: | --- |\n| Kick | -3 dB | Only if it masks the bass |\n| Pad | +1.25 dB | Keep the vocal unchanged |")
    assert "Row one" in doc.text and "Row two" in doc.text
    assert "Part: Kick" in doc.text and "Gain: minus three decibels" in doc.text
    assert "Qualification: Only if it masks the bass" in doc.text
    assert "Part: Pad" in doc.text and "Gain: plus one point two five decibels" in doc.text
    assert "Qualification: Keep the vocal unchanged" in doc.text
    assert doc.text.index("Kick") < doc.text.index("Pad")
    assert "|" not in doc.text


def test_irregular_table_keeps_extra_and_empty_cells():
    doc = prepare_speech("Name | Value\n--- | ---\nDry | | retained\nWet | 2")
    assert "Value: empty" in doc.text and "Column three: retained" in doc.text
    assert "Name: Wet" in doc.text and "Value: two" in doc.text


def test_escaped_pipe_in_table_is_not_an_extra_column():
    doc = prepare_speech("Name | Choice\n--- | ---\nMode | left \\| right")
    assert "Choice: left vertical bar right" in doc.text
    assert "Column three" not in doc.text


def test_selected_citations_use_labels_and_grouped_sources_without_raw_urls():
    doc = prepare_speech("Check the detector [KB3, KB4]. Verify dates [1].\nSource: [KB3]", [
        {"marker": "[KB3]", "title": "Ableton Compressor manual", "url": "https://example.com/a"},
        SimpleNamespace(marker="[KB4]", title="Mono comparison guide", url="https://example.com/b"),
        {"marker": "[1]", "publisher": "Official release notes"},
    ])
    for label in ("Ableton Compressor manual", "Mono comparison guide", "Official release notes"):
        assert label in doc.text
    assert "https" not in doc.text and "[" not in doc.text and "]" not in doc.text
    assert doc.text.index("Ableton") < doc.text.index("Mono comparison")


def test_unknown_citation_does_not_invent_a_publisher():
    doc = prepare_speech("See [KB99] and [2].")
    assert "knowledge base source ninety nine" in doc.text
    assert "source two" in doc.text


def test_link_destinations_are_not_synthesizer_instructions():
    doc = prepare_speech("Read [this phrase](/ðɪs fɹeɪz/) and [another phrase](+9). [Manual](https://example.com/docs_(v2)).")
    assert "this phrase and another phrase" in doc.text and "Manual" in doc.text
    for forbidden in ("ð", "ɹ", "/", "+9", "https", "[", "]", "(", ")"):
        assert forbidden not in doc.text


def test_escaped_html_markup_cannot_reintroduce_kokoro_controls():
    doc = prepare_speech("&#91;Keep these words&#93;(/kiːp/) &lt;break time='5s'/&gt; Continue here.")
    assert "Keep these words" in doc.text and "Continue here" in doc.text
    assert "[" not in doc.text and "<" not in doc.text and "]" not in doc.text
    assert "less than break" in doc.text  # Literal markup, never SSML execution.


def test_code_blocks_keep_literal_words_and_commands_without_executing():
    doc = prepare_speech('Here is code:\n```python\nprint("hello")\nvalue = 2.75\n```\nKeep the remainder unchanged.')
    assert "Code example" in doc.text and "python" in doc.text
    assert "print open parenthesis quote hello quote close parenthesis" in doc.text
    assert "value equals" in doc.text
    assert "Keep the remainder unchanged" in doc.text
    assert "```" not in doc.text and "(" not in doc.text


def test_unclosed_code_is_still_fully_spoken():
    doc = prepare_speech("First line.\n```sh\necho retained\nlasttoken")
    assert "echo retained" in doc.text and "lasttoken" in doc.text and "End code example" in doc.text


def test_bare_url_is_a_link_label_not_raw_speech_markup():
    doc = prepare_speech("Read https://example.com/manual.", [{"title": "Official manual", "url": "https://example.com/manual"}])
    assert "Official manual" in doc.text and "https://" not in doc.text


@pytest.mark.parametrize("text", ["こんにちは", "Привет", "مرحبا", "यह एक गीत है", "שלום"])
def test_clear_unsupported_scripts_raise_safe_typed_error(text):
    with pytest.raises(SpeechPreparationError) as exc:
        prepare_speech(text)
    assert exc.value.code == "unsupported_language" and text not in str(exc.value)


def test_accented_latin_names_are_not_language_failures():
    doc = prepare_speech("Beyoncé and José discuss a café recording.")
    assert "Beyoncé" in doc.text and "José" in doc.text and "café" in doc.text


def test_latin_language_detection_limit_is_explicit_not_a_false_guarantee():
    from app.services import speech_text
    assert "Latin-script language identification" in speech_text.__doc__
    assert speech_text.SUPPORTED_SPEECH_LANGUAGES == ("en",)


def test_chunking_is_ordered_bounded_and_covers_the_full_prepared_answer():
    source = " ".join(f"Dr. Rivera checks part {i}, e.g. the pad, and keeps qualifier {i} intact." for i in range(90))
    one, two = prepare_speech(source), prepare_speech(source)
    assert one == two and len(one.chunks) > 1
    assert " ".join(one.chunks) == one.text
    assert all(0 < len(chunk) <= MAX_SPEECH_CHUNK_CHARS for chunk in one.chunks)
    assert all(not chunk.endswith(("Dr.", "e.g.")) for chunk in one.chunks[:-1])
    assert "qualifier eighty nine intact" in one.text
    assert one.text.count("qualifier") == 90


def test_long_sentence_splits_on_phrases_without_losing_words():
    text = ", ".join("preserve term" + str(i) for i in range(150))
    doc = prepare_speech(text)
    assert " ".join(doc.chunks) == doc.text
    assert all(len(part) <= MAX_SPEECH_CHUNK_CHARS for part in doc.chunks)
    assert doc.text.endswith("term149.")


def test_document_is_immutable():
    doc = prepare_speech("Keep this answer.")
    assert isinstance(doc, SpeechDocument) and isinstance(doc.chunks, tuple)
    with pytest.raises(FrozenInstanceError):
        doc.text = "Changed"


@pytest.mark.parametrize("value,code", [(None, "speech_invalid_input"), ("", "speech_empty"), (" \n\t", "speech_empty"), ("x" * (MAX_SPEECH_INPUT_CHARS + 1), "speech_input_too_long"), ("x" * 651, "speech_input_too_long")])
def test_limits_fail_explicitly_instead_of_summarizing_or_truncating(value, code):
    with pytest.raises(SpeechPreparationError) as exc:
        prepare_speech(value)
    assert exc.value.code == code


def test_compact_math_is_not_mistaken_for_markdown_emphasis():
    doc = prepare_speech("2*3*4=24. x+y=z.")
    assert "two times three times four equals twenty four" in doc.text
    assert "x plus y equals z" in doc.text


def test_code_paths_and_operators_use_literal_readings():
    doc = prepare_speech('```sh\ncurl https://example.com/a\nrm -rf /tmp/example\n```')
    assert "https colon slash slash example dot com slash a" in doc.text
    assert "rm dash rf slash tmp slash example" in doc.text
    assert "https://" not in doc.text


def test_ratio_context_does_not_change_a_timestamp_near_compressor_advice():
    doc = prepare_speech("At 1:30, adjust the compressor ratio to 4:1.")
    assert "At one:thirty" in doc.text
    assert "four to one" in doc.text
    assert "one to thirty" not in doc.text


def test_code_identifiers_are_not_reinterpreted_as_audio_units_or_music():
    doc = prepare_speech("```python\nEQ = 2\nRMS = 3\n```\nOutside code, EQ means equalization.")
    assert "EQ equals two" in doc.text and "RMS equals three" in doc.text
    assert "Outside code, equalization means equalization" in doc.text


def test_first_chunk_is_smaller_without_losing_the_remainder():
    from app.services.speech_text import FIRST_SPEECH_CHUNK_CHARS
    doc = prepare_speech(" ".join("Keep this sentence and its full qualification." for _ in range(24)))
    assert len(doc.chunks[0]) <= FIRST_SPEECH_CHUNK_CHARS
    assert len(doc.chunks) > 2
    assert " ".join(doc.chunks) == doc.text


@pytest.mark.parametrize("table", [
    "| Control | Supplied value |\n| --- | --- |\n| Compressor ratio | 4:1 |",
    "| Ratio | Attack |\n| --- | --- |\n| 4:1 | 20 ms |",
    "| Control | Supplied value | Timestamp |\n| --- | --- | --- |\n| Compression ratio | 4:1 | 1:30 |",
])
def test_table_ratio_context_does_not_leak_to_timestamps(table):
    text = prepare_speech(table).text
    assert "four to one" in text
    if "Timestamp" in table:
        assert "one:thirty" in text and "one to thirty" not in text
