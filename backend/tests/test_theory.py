import pytest

from app.services.theory import (
    camelot_to_key,
    chord_in_key,
    compatible_keys,
    diatonic_chords,
    key_to_camelot,
    percent_change,
    scale_notes,
    semitones_for_tempo_change,
)


def test_camelot_known_keys():
    assert camelot_to_key("8A") == ("A", "minor")
    assert camelot_to_key("8B") == ("C", "major")
    assert camelot_to_key("5A") == ("C", "minor")
    assert key_to_camelot("F#", "minor") == "11A"
    assert key_to_camelot("Db", "major") == "3B"


def test_camelot_round_trip_all_24():
    for number in range(1, 13):
        for letter in "AB":
            code = f"{number}{letter}"
            assert key_to_camelot(*camelot_to_key(code)) == code


def test_invalid_camelot():
    with pytest.raises(ValueError):
        camelot_to_key("13A")


def test_compatible_keys_and_wraparound():
    assert compatible_keys("8A") == {"same": "8A", "relative": "8B", "up_one": "9A", "down_one": "7A"}
    assert compatible_keys("1A")["down_one"] == "12A"
    assert compatible_keys("12B")["up_one"] == "1B"


def test_scales_and_chords():
    assert scale_notes("A", "minor") == ["A", "B", "C", "D", "E", "F", "G"]
    assert [c for _, c in diatonic_chords("C", "major")] == ["C", "Dm", "Em", "F", "G", "Am", "Bdim"]
    assert not chord_in_key("F#", "A", "minor")
    assert chord_in_key("F", "A", "minor")


def test_tempo_math():
    assert round(semitones_for_tempo_change(120, 126), 2) == 0.84
    assert round(percent_change(120, 126), 1) == 5.0


def test_major_and_minor_symbol_case_is_preserved():
    from app.services.theory import chord_symbol_notes
    from app.services.theory_router import try_theory
    assert chord_symbol_notes('CM') == ['C', 'E', 'G']
    assert chord_symbol_notes('Cm') == ['C', 'Eb', 'G']
    assert chord_symbol_notes('CM7') == ['C', 'E', 'G', 'B']
    assert chord_symbol_notes('Cm7') == ['C', 'Eb', 'G', 'Bb']
    assert 'C major (C E G)' in try_theory('Does CM fit in C major?')
