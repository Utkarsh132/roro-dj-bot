from app.services.theory_router import try_theory


def test_camelot_8a():
    r = try_theory("I'm on 8A, what are my safe next keys?")
    assert "8A (A minor)" in r and "7A (D minor)" in r and "9A (E minor)" in r and "8B (C major)" in r
    assert "Ab" not in r and "8D" not in r


def test_camelot_wraps_around():
    r = try_theory("Which keys mix with 12A?")
    assert "1A" in r and "11A" in r and "12B" in r


def test_chord_not_in_key():
    r = try_theory("Is a F# chord in A minor?")
    assert "root F# is outside A minor" in r and "A B C D E F G" in r
    assert "complete chord cannot be diatonic" in r


def test_chord_in_key():
    reply = try_theory("Does a G chord fit in C major?")
    assert "does not specify a quality" in reply
    assert "G major (G B D) is in the key" in reply
    assert "G minor (G Bb D) is not in the key" in reply


def test_key_to_camelot():
    assert "8A" in try_theory("What is the Camelot code for A minor?")


def test_scale_notes():
    assert "F G A Bb C D E" in try_theory("What notes are in F major?")


def test_tempo_change():
    r = try_theory("I go from 124 BPM to 128 BPM, how big is that?")
    assert "3.2%" in r and "up" in r


def test_non_theory_goes_to_llm():
    assert try_theory("Plan a 60 minute melodic techno set.") is None
    assert try_theory("What is the exact BPM and key of 'Glass Harbor' by Mira Lenz?") is None
    assert try_theory("Studio context: tempo 126 BPM, peak -0.3 dBFS, clipping 1.5%. How should I EQ?") is None
    assert try_theory("Give me a lyric hook idea") is None


def test_set_range_is_not_mistaken_for_tempo_arithmetic():
    assert try_theory('Plan a 60-minute melodic techno set from 120 to 128 BPM in four phases.') is None
    assert try_theory('Build a house beat from 120 to 124 BPM.') is None
    assert '3.2%' in try_theory('I am moving from 124 BPM to 128 BPM. What is the percentage change?')


def test_project_notes_do_not_change_the_request():
    from scripts.benchmark_live import cases
    selected = [case for case in cases() if case['id'].startswith(('02-', '03-', '04-', '05-'))]
    assert len(selected) == 20
    for case in selected:
        reply = try_theory(case['message'])
        if case['id'].startswith('02-'):
            assert reply == 'C major: C D E F G A B.'
        elif case['id'].startswith('03-'):
            assert 'relative major of A minor is C major' in reply
        elif case['id'].startswith('04-'):
            assert 'perfect fifth spans 7 semitones' in reply
        else:
            assert 'last 64 seconds' in reply and '128 beats' in reply


def test_relative_key_spelling():
    assert 'relative minor of C major is A minor' in try_theory('What is the relative minor of C major?')
    assert 'relative major of Eb minor is Gb major' in try_theory('What is the relative major of Eb minor?')
    assert 'relative minor of F# major is D# minor' in try_theory('What is the relative minor of F# major?')


def test_standard_named_intervals():
    assert 'minor third spans 3 semitones' in try_theory('How many semitones are in a minor third?')
    assert 'diminished fifth spans 6 semitones' in try_theory('How many semitones are in a diminished fifth?')
    assert 'augmented fourth spans 6 semitones' in try_theory('How many half-steps are in an augmented fourth?')
    assert try_theory('How many semitones are in a major fifth?') is None
    assert try_theory('How many semitones are in a perfect ninth?') is None


def test_four_four_duration_is_exact_and_beat_unit_explicit():
    assert 'last 64 seconds' in try_theory('How long do 32 bars of 4/4 take at 120 BPM?')
    assert 'last 12 seconds' in try_theory('How long do 8 bars of 4/4 take at 160 BPM?')
    assert try_theory('How long do 8 bars of 6/8 take at 90 BPM?') is None
    assert try_theory('How long do 8 bars of 4/4 take at dotted-quarter 90 BPM?') is None
    assert try_theory('How long do 8 bars of 4/4 take at eighth-note 90 BPM?') is None
    assert try_theory('How long do 0 bars of 4/4 take at 120 BPM?') is None
    assert try_theory('How long do 8 bars of 4/4 take at 0 BPM?') is None


def test_membership_key_context_can_be_on_another_line():
    reply = try_theory('Does D major fit?\nThe key is A natural minor.\nPlease check the full triad.')
    assert 'D major (D F# A)' in reply and 'F# is not' in reply
    reply = try_theory('The song is in C major.\nDoes G7 fit?\nCheck every chord tone.')
    assert 'G dominant seventh (G B D F)' in reply and 'fully diatonic to C major' in reply


def test_request_can_follow_context_lines():
    assert 'F G A Bb C D E' in try_theory('I am making a practice song.\nWhat notes are in F major?')
    assert 'F# is not' in try_theory('I am making a practice song.\nDoes D major fit in A minor?')


def test_chord_extensions_stay_supported():
    assert 'C major seventh (C E G B)' in try_theory('Does CM7 fit in C major?')
    assert 'B half-diminished seventh (B D F A)' in try_theory('Does Bm7b5 fit in A minor?')
    assert 'D suspended fourth (D G A)' in try_theory('Does Dsus4 fit in C major?')
    assert 'C diminished seventh (C Eb Gb Bbb)' in try_theory('Does Cdim7 fit in C major?')


def test_grammar_and_general_advice_are_not_chord_membership():
    assert try_theory('I am practicing in C major. Please help with my compressor.') is None
    assert try_theory('The key is C major. Project note: I am practicing original music.') is None
    assert try_theory('What chord progression in A minor fits a sad chorus?') is None
    assert try_theory('Explain a minor issue with routing.') is None


def test_camelot_describes_candidates_without_energy_guarantees():
    reply = try_theory('What keys mix with Camelot 8A?')
    assert '8B (C major)' in reply and '7A (D minor)' in reply and '9A (E minor)' in reply
    assert 'energy up' not in reply and 'energy down' not in reply
    assert 'do not establish energy or guarantee a clean mix' in reply
    assert try_theory('What is 8A on the Camelot wheel?') == '8A (A minor) on the Camelot wheel.'
    reply = try_theory('Can I mix 8A into 2B? Check both keys.')
    assert '2B (F# major)' in reply and 'outside the standard' in reply
    reply = try_theory('Can I mix 8A into 8B? Check both keys.')
    assert '8B (C major)' in reply and 'a standard neighboring/relative/same-key candidate' in reply


def test_unsupported_or_creative_qualifications_do_not_get_partial_answers():
    assert try_theory('Does D/F# chord fit in C major?') is None
    assert try_theory('Does C7#9 fit in C major?') is None
    assert try_theory('In A minor, can I use D major as a borrowed IV chord?') is None
    assert try_theory('What notes are in C major and how should I use them in a melody?') is None
    assert try_theory('How do I use the 7 semitones of a perfect fifth for a lyric melody?') is None
    assert 'relative major of A minor is C major' in try_theory('What is the relative major?\nThe key is A minor.')
