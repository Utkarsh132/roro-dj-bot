import pytest

from app.services.theory import CAMELOT_MAJOR, CAMELOT_MINOR, chord_in_key, pitch_class, scale_notes

ROOTS = ["C", "C#", "Db", "D", "D#", "Eb", "E", "F", "F#", "Gb", "G", "G#", "Ab", "A", "A#", "Bb", "B"]


@pytest.mark.parametrize("root", ROOTS)
@pytest.mark.parametrize("mode", ["major", "minor"])
def test_each_letter_used_once_and_pitches_correct(root, mode):
    notes = scale_notes(root, mode)
    assert sorted(n[0] for n in notes) == sorted("CDEFGAB")
    steps = [0, 2, 4, 5, 7, 9, 11] if mode == "major" else [0, 2, 3, 5, 7, 8, 10]
    assert [pitch_class(n) for n in notes] == [(pitch_class(root) + s) % 12 for s in steps]


@pytest.mark.parametrize("table,mode", [(CAMELOT_MAJOR, "major"), (CAMELOT_MINOR, "minor")])
def test_all_camelot_keys_have_no_double_accidentals(table, mode):
    for root in table.values():
        assert not any("##" in n or "bb" in n for n in scale_notes(root, mode))


@pytest.mark.parametrize("root,mode,expected", [
    ("Eb", "minor", "Eb F Gb Ab Bb Cb Db"),
    ("F#", "major", "F# G# A# B C# D# E#"),
    ("A", "minor", "A B C D E F G"),
    ("F", "major", "F G A Bb C D E"),
    ("Db", "major", "Db Eb F Gb Ab Bb C"),
    ("G#", "minor", "G# A# B C# D# E F#"),
])
def test_known_scales(root, mode, expected):
    assert " ".join(scale_notes(root, mode)) == expected


def test_chord_in_key_with_unusual_spellings():
    assert chord_in_key("B", "Eb", "minor")
    assert chord_in_key("F", "F#", "major")  # F is enharmonic E#, the seventh degree
    assert not chord_in_key("F#", "A", "minor")
