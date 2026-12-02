"""Application facts/claim checks; model usefulness still needs semantic review."""
from fractions import Fraction
import json
import pytest
from app.services import theory_evidence as t
from app.services.theory import chord_symbol_notes
from app.theory_evidence_models import TheoryResult


def result(query):
    return t.evidence_for_request(query)[0]


def num(value):
    return Fraction(value['numerator'], value['denominator'])


@pytest.mark.parametrize('symbol,notes', [
    ('Bb minor',['Bb','Db','F']), ('F# major',['F#','A#','C#']), ('Cb major',['Cb','Eb','Gb']),
    ('G# minor',['G#','B','D#']), ('B major seventh',['B','D#','F#','A#']),
    ('C# diminished seventh',['C#','E','G','Bb']), ('F augmented',['F','A','C#']),
    ('Eb sus2',['Eb','F','Bb']), ('D sus4',['D','G','A']), ('Bm7b5',['B','D','F','A']),
])
def test_chord_spellings_reuse_existing_functions(symbol,notes):
    r=result(f'Spell {symbol} chord.')
    assert r.status=='success'
    assert r.output['notes']==notes==chord_symbol_notes(t._symbol(symbol))
    assert r.inputs['root']==notes[0]


@pytest.mark.parametrize('query',['Spell B-flat minor.','Spell B♭ minor.','Spell "Bb minor".','Spell F-sharp major chord.'])
def test_written_and_quoted_note_operands(query):
    assert result(query).status=='success'


@pytest.mark.parametrize('query',['Spell C9 chord.','Spell Cmaj9.','Spell Cadd9.','Spell C/E chord.','Spell F# major in first inversion.'])
def test_unsupported_chord_no_invented_tones(query):
    r=result(query)
    assert r.status=='unsupported' and r.output=={}


def test_ambiguous_quality_one_question():
    r=result('Spell C chord.')
    assert r.status=='clarification_needed' and 'quality' in r.clarification
    assert t.render_facts([r]).count('?')==1


@pytest.mark.parametrize('query', ['Spell a C minor triad.', 'Spell the C minor triad.', 'List the notes of a C minor chord.', 'Spell a "C minor" triad.', 'List the notes of a "C minor" chord.'])
def test_indefinite_article_is_not_an_extra_a_chord(query):
    results = t.evidence_for_request(query)
    assert len(results) == 1
    assert results[0].status == 'success' and results[0].output['notes'] == ['C', 'Eb', 'G']


@pytest.mark.parametrize('query', ['Spell A major chord.', 'Spell an A major chord.', 'Spell an "A major" chord.'])
def test_a_root_is_preserved_with_or_without_article(query):
    results = t.evidence_for_request(query)
    assert len(results) == 1
    assert results[0].output['notes'] == ['A', 'C#', 'E']


def test_root_membership_not_whole_chord():
    r=result('Does D major fit A natural minor? Explain why.')
    assert r.operation=='chord_membership' and r.inputs['scale_form']=='natural minor'
    assert r.output['root_in_scale'] is True and r.output['whole_chord_in_scale'] is False
    assert r.output['per_note_membership']==[{'note':'D','in_scale':True},{'note':'F#','in_scale':False},{'note':'A','in_scale':True}]


@pytest.mark.parametrize('query',['Does E7 fit A minor?','Check E7 chord against A natural minor.'])
def test_minor_is_natural(query):
    r=result(query)
    assert r.output['scale_notes']==['A','B','C','D','E','F','G']
    assert r.output['whole_chord_in_scale'] is False
    assert r.output['per_note_membership'][1]=={'note':'G#','in_scale':False}


def test_scale_spelling_preserved():
    r=result('List notes in F# major scale.')
    assert r.operation=='scale_notes' and r.output['notes']==['F#','G#','A#','B','C#','D#','E#']


def test_harmonic_minor_not_silently_natural():
    assert all(r.operation!='chord_membership' or r.status!='success' for r in t.evidence_for_request('Does E7 fit A harmonic minor?'))


@pytest.mark.parametrize('bars,meter,bpm,unit,quarters,seconds',[
    ('32','4/4','96','',128,Fraction(80)), ('7','3/4','105','',21,Fraction(12)),
    ('5','5/4','100','quarter-note ',25,Fraction(15)),
    ('9','7/8','140','quarter-note ',Fraction(63,2),Fraction(27,2)),
    ('8','6/8','120','dotted-quarter ',24,Fraction(8)),
    ('4','2/2','60','half-note ',16,Fraction(8)),
    ('3/2','3/4','112.5','',Fraction(9,2),Fraction(12,5)),
    ('2.5','4/4','127.5','',10,Fraction(80,17)), ('2','3/8','90','eighth-note ',3,Fraction(4)),
])
def test_exact_duration_units_and_rounding(bars,meter,bpm,unit,quarters,seconds):
    r=result(f'Calculate how long {bars} bars of {meter} last at {bpm} {unit}BPM.')
    assert r.status=='success'
    assert num(r.output['total_quarter_notes'])==quarters and num(r.output['total_seconds'])==seconds
    assert num(r.output['total_minutes'])==seconds/60 and r.units['total_seconds']=='seconds'
    assert ('assumed' in r.display)==(not bool(unit))
    assert json.loads(r.model_dump_json())['output']==r.output


@pytest.mark.parametrize('query',[
    'How long are 0 bars of 4/4 at 120 BPM?','How long are -2 bars of 4/4 at 120 BPM?',
    'How long are 8 bars of 4/4 at 0 BPM?','How long are 8 bars of 4/4 at -120 BPM?',
    'How long are 8 bars of 4/0 at 120 BPM?','How long are 8 bars of -4/4 at 120 BPM?',
    'How long are 8 bars of 4/3 at 120 BPM?','How long are 100001 bars of 4/4 at 120 BPM?',
    'How long are 8 bars of 4/4 at 1001 BPM?','How long are 8 bars of 4/4 at 120/0 BPM?',
    'How long are 8 bars of 4/4 at 120 whole-note BPM?',
])
def test_invalid_inputs(query):
    r=result(query)
    assert r.status=='unsupported' and not r.output


@pytest.mark.parametrize('query,missing',[
    ('How long are 8 bars of 4/4?','bpm'),('How long are 8 bars at 120 BPM?','meter'),
    ('How long are the bars of 4/4 at 120 BPM?','bars'),('How long are 8 bars of 6/8 at 120 BPM?','tempo_unit'),
])
def test_missing_inputs_honest(query,missing):
    r=result(query)
    assert r.status=='clarification_needed' and missing in r.inputs['missing']
    assert not r.output and r.clarification.endswith('?')


def test_creative_note_value_does_not_change_bpm_unit():
    r=result('Calculate 8 bars of 4/4 at 120 BPM and suggest an eighth-note transition.')
    assert num(r.output['total_seconds'])==16 and r.inputs['tempo_unit']=='quarter'


@pytest.mark.parametrize('tempo,meter,seconds,unit,explicit', [
    ('120 quarter-note beats per minute', '4/4', 16, 'quarter', True),
    ('60 half-note beats per minute', '4/4', 16, 'half', True),
    ('120 eighth-note beats per minute', '4/4', 32, 'eighth', True),
    ('120 dotted-quarter beats per minute', '6/8', 8, 'dotted-quarter', True),
    ('120 beats per minute', '4/4', 16, 'quarter', False),
    ('120 quarter-note BPM', '4/4', 16, 'quarter', True),
])
def test_spelled_out_tempo_rate_keeps_exact_beat_unit_math(tempo,meter,seconds,unit,explicit):
    r=result(f'At {tempo}, how many seconds are 8 bars of {meter}? Give the exact result.')
    assert r.status=='success'
    assert num(r.output['total_seconds'])==seconds
    assert r.inputs['tempo_unit']==unit
    assert r.inputs['tempo_unit_explicit'] is explicit


@pytest.mark.parametrize('text', [
    'Revise that idea so the pad drops out in the last bar. Keep the other instructions.',
    'Revise it so the drums take over in the last two bars.',
    'Make the pad last 8 bars at 126 BPM.',
    'Take 4 bars to introduce the bass, then remove the pad.',
])
def test_creative_arrangement_verbs_do_not_open_duration_calculation(text):
    history=[
        {'role':'user','content':'Suggest an instrumental four-bar house breakdown at 126 BPM using only drums, bass and a pad. Exactly two sentences. No lyrics.'},
        {'role':'assistant','content':'Use a four-bar drum and bass breakdown. Let a sustained pad open gradually.'},
    ]
    assert t.evidence_for_request(text,history)==[]


def test_long_form_tempo_resumes_only_attributable_pending_duration():
    pending=result('Calculate 8 bars of 4/4.')
    history=[{'role':'assistant','tool_evidence':[pending]}]
    resumed=t.evidence_for_request('120 quarter-note beats per minute.',history)[0]
    assert resumed.status=='success' and num(resumed.output['total_seconds'])==16
    assert not t.evidence_for_request('120 quarter-note beats per minute.',[{'role':'assistant','content':'What tempo for the breakdown?'}])
    assert not t.evidence_for_request('Instead write lyrics at 120 beats per minute.',history)


def test_duration_question_and_conflicting_long_form_rates_remain_explicit():
    assert num(result('How much time do 8 bars of 4/4 take at 120 BPM?').output['total_seconds'])==16
    bad=result('Calculate 8 bars of 4/4 at 120 beats per minute and 90 BPM.')
    assert bad.status=='unsupported' and not bad.output
    quoted=t.evidence_for_request('Critique this note: "Calculate 8 bars of 4/4 at 120 beats per minute."')
    assert quoted==[]


def test_combined_extracts_all_facts():
    query='Spell Bb minor and F# major; calculate 32 bars of 4/4 at 96 BPM. Explain a practical transition.'
    rows=t.evidence_for_request(query)
    assert [r.operation for r in rows]==['chord_tones','chord_tones','duration']
    assert [r.id for r in rows]==['th1','th2','th3'] and t.requires_generation(query,rows)
    assert 'Treat successful values, units and assumptions as authoritative' in t.evidence_context(rows)


@pytest.mark.parametrize('query',[
    'Explain the wording "Calculate 32 bars of 4/4 at 96 BPM".',
    'Critique this note: "Spell F# major and calculate 8 bars of 4/4 at 120 BPM."',
    'Explain harmony.\nReference notes:\nSpell Bb minor. How long are 32 bars of 4/4 at 96 BPM?',
    'Explain harmony.\n```\nSpell F# major. Calculate 32 bars of 4/4 at 96 BPM.\n```',
    '> Calculate 32 bars of 4/4 at 96 BPM.\nExplain that paragraph.',
])
def test_reference_and_quotation_not_calculation(query):
    assert t.evidence_for_request(query)==[]


def test_reference_numbers_cannot_fill_missing_tempo():
    r=result('How long are 8 bars of 4/4? Unrelated notes say "120 BPM".')
    assert r.status=='clarification_needed' and r.inputs['missing']==['bpm']


def test_reference_request_heading_resumes():
    r=result('Reference notes:\nCalculate 16 bars of 4/4 at 90 BPM.\nRequest: Calculate 8 bars of 3/4 at 120 BPM.')
    assert num(r.inputs['bars'])==8 and num(r.output['total_seconds'])==12


def test_pending_followup_requires_metadata():
    pending=result('Calculate 32 bars of 4/4.')
    history=[{'role':'user','content':'Calculate 32 bars of 4/4.'},{'role':'assistant','tool_evidence':[pending.model_dump()]}]
    r=t.evidence_for_request('96 BPM',history)[0]
    assert r.status=='success' and num(r.output['total_seconds'])==80
    assert t.evidence_for_request('96 BPM',[{'role':'assistant','content':'What BPM for 32 bars of 4/4?'}])==[]


def test_compound_pending_unit_followup():
    pending=result('Calculate 8 bars of 6/8 at 120 BPM.')
    r=t.evidence_for_request('Dotted-quarter notes.',[{'role':'assistant','tool_evidence':[pending]}])[0]
    assert num(r.output['total_seconds'])==8


def test_stale_metadata_or_new_task_not_reused():
    pending=result('Calculate 32 bars of 4/4.')
    assert not t.evidence_for_request('96 BPM',[{'role':'assistant','tool_evidence':[pending]},{'role':'assistant','content':'A rhyme suggestion.'}])
    assert not t.evidence_for_request('Instead write lyrics at 96 BPM',[{'role':'assistant','tool_evidence':[pending]}])


@pytest.mark.parametrize('text',[
    'The total duration is 80 seconds, or 4/3 minutes.','Those 32 bars last 1:20.',
    'The section has 128 beats.','Each bar lasts 2.5 seconds.','Try four layers and a 4-second fade.',
    'The transition can feel relaxed; try eight layers.',
])
def test_equivalent_units_unrelated_counts(text):
    rows=t.evidence_for_request('Calculate 32 bars of 4/4 at 96 BPM. Explain a transition.')
    assert not t.validate_explanation(text,rows)


@pytest.mark.parametrize('text,rule',[
    ('The duration is 64 seconds.','theory_duration'),('Those 32 bars last 0:64.','theory_duration'),
    ('The section takes 80 minutes.','theory_duration'),('Those 32 bars contain 32 beats.','theory_beats'),
    ('Each bar lasts 1.25 seconds.','theory_duration'),
])
def test_duration_contradictions(text,rule):
    rows=t.evidence_for_request('Calculate 32 bars of 4/4 at 96 BPM. Explain a transition.')
    assert rule in {v.rule for v in t.validate_explanation(text,rows)}


def test_rounded_rational_needs_label():
    rows=t.evidence_for_request('Calculate 7 bars of 4/4 at 126 BPM. Explain.')
    assert num(rows[0].output['total_seconds'])==Fraction(40,3)
    assert not t.validate_explanation('That lasts approximately 13.333 seconds.',rows)
    assert t.validate_explanation('That lasts exactly 13.333 seconds.',rows)
    assert t.validate_explanation('That lasts 13.333 seconds.',rows)


@pytest.mark.parametrize('text',['F# major notes are F#, A#, C#.','F# major contains C#, F#, A#.','F# major has a bright sound; try four layers.'])
def test_correct_chord_or_creative_description(text):
    assert not t.validate_explanation(text,t.evidence_for_request('Spell F# major chord and explain a voicing.'))


@pytest.mark.parametrize('text',['F# major notes are F#, A, C#.','F# major contains F#, A#, C#, E.','F# major contains E.'])
def test_chord_contradictions(text):
    assert 'theory_chord_tones' in {v.rule for v in t.validate_explanation(text,t.evidence_for_request('Spell F# major chord and explain a voicing.'))}


def test_scale_spelling_not_erased_as_enharmonic():
    assert t.validate_explanation('F# major scale: F#, G#, A#, B, C#, D#, F.',t.evidence_for_request('List F# major scale notes and explain.'))


@pytest.mark.parametrize('text',['The whole chord fits the key because its root is in the scale.','D major is diatonic to A minor.'])
def test_membership_contradictions(text):
    assert 'theory_chord_membership' in {v.rule for v in t.validate_explanation(text,t.evidence_for_request('Does D major fit A natural minor? Explain.'))}


def test_conditional_membership_alternative_is_suggestion():
    assert not t.validate_explanation('The root is in the scale, but the whole chord does not fit; try D minor as a diatonic alternative.',t.evidence_for_request('Does D major fit A natural minor? Explain.'))


def test_unsupported_not_promoted_in_independent_explanation():
    rows=t.evidence_for_request('Spell C9 chord and calculate 8 bars of 4/4 at 120 BPM. Explain.')
    assert 'theory_unverified_claim' in {v.rule for v in t.validate_explanation('C9 contains C, E, G, Bb, D.',rows)}
    assert not t.validate_explanation('C9 remains unsupported; the verified duration can guide a transition.',rows)


def test_pending_duration_not_promoted():
    rows=t.evidence_for_request('Spell F# major chord and calculate 8 bars of 6/8 at 120 BPM. Explain.')
    assert 'theory_unverified_claim' in {v.rule for v in t.validate_explanation('Those bars last 12 seconds.',rows)}


def test_jsonsafe_model_defaults():
    r=TheoryResult(id='th1',operation='chord_tones',status='success',display='C major: C, E, G.',supported_scope='triads')
    assert r.inputs==r.output==r.units=={} and r.assumptions==[]


@pytest.mark.parametrize('query',['Spell chord "B-flat minor".','Does "D major" fit "A natural minor"?','Spell ‘F-sharp minor’.'])
def test_explicit_quoted_chord_operand_variants(query):
    assert result(query).status=='success'


def test_independent_duration_clauses_not_mixed():
    rows=t.evidence_for_request('Calculate 8 bars of 4/4 at 120 BPM and 6 bars of 3/4 at 90 BPM.')
    assert [num(r.output['total_seconds']) for r in rows]==[16,12]


@pytest.mark.parametrize('query',[
    'Calculate 8 bars of 999999999999999999999/4 at 120 BPM.',
    'Calculate 8 bars of 4.5/4 at 120 BPM.',
    'Calculate 8 bars of 4/4 at 120 BPM and 90 BPM.',
])
def test_unreasonable_or_conflicting_meter_tempo(query):
    r=result(query)
    assert r.status=='unsupported' and not r.output


@pytest.mark.parametrize('text',['F# is in A natural minor.','G# is in A minor.','D is outside A natural minor.'])
def test_per_note_membership_assertions(text):
    rows=t.evidence_for_request('Does D major fit A natural minor? Explain.')
    assert 'theory_note_membership' in {v.rule for v in t.validate_explanation(text,rows)}


@pytest.mark.parametrize('symbol', ['Bb minor','F# major','Eb sus2','D sus4','F augmented','C# diminished seventh','B major seventh','Bm7b5'])
@pytest.mark.parametrize('style', ['oxford','plain_and','escaped_sharps','reordered'])
def test_complete_note_lists_accept_supported_spellings(symbol,style):
    rows=t.evidence_for_request(f'Spell {symbol} chord and explain.')
    notes=list(rows[0].output['notes'])
    if style=='reordered':
        notes=notes[1:]+notes[:1]
    rendered=', '.join(notes[:-1])+(', and ' if style!='plain_and' else ' and ')+notes[-1]
    if style=='escaped_sharps':
        rendered=rendered.replace('#',r'\#')
    assert not t.validate_explanation(f'{symbol} contains the notes {rendered}.',rows)


@pytest.mark.parametrize('text',[
    'F# major contains the notes F#, A#, and E.',
    r'F# major contains the notes F\#, A\#, and E.',
    'F# major contains the notes F#, A#, C#, and E.',
])
def test_oxford_note_lists_still_reject_wrong_or_added_tone(text):
    rows=t.evidence_for_request('Spell F# major chord and explain.')
    assert 'theory_chord_tones' in {v.rule for v in t.validate_explanation(text,rows)}


@pytest.mark.parametrize('subject',['Each bar','A bar','A full bar','A whole bar','One bar'])
def test_bar_scope_qualified_rounding_uses_per_bar_evidence(subject):
    rows=t.evidence_for_request('Calculate 2.5 bars of 5/4 at 87.5 BPM. Explain.')
    assert num(rows[0].output['seconds_per_bar'])==Fraction(24,7)
    assert num(rows[0].output['total_seconds'])==Fraction(60,7)
    assert not t.validate_explanation(f'{subject} contains 5 quarter notes, taking approximately 3.429 seconds.',rows)
    bad=t.validate_explanation(f'{subject} contains 5 quarter notes, taking about 2.857 seconds.',rows)
    assert bad[0].rule=='theory_duration' and '24/7' in bad[0].expected


def test_explicit_quarter_note_count_not_generic_melody_note_count():
    rows=t.evidence_for_request('Calculate 2.5 bars of 5/4 at 87.5 BPM. Explain.')
    assert 'theory_beats' in {v.rule for v in t.validate_explanation('A full bar contains 4 quarter notes.',rows)}
    assert not t.validate_explanation('Suggest three notes for the melody.',rows)


@pytest.mark.parametrize('tempo_marking',['87.5 quarter-note BPM','175/2 quarter-note BPM','87.5 quarter notes per minute','87.5 quarter-note beats per minute'])
def test_tempo_marking_is_rate_not_section_beat_count(tempo_marking):
    rows=t.evidence_for_request('Calculate 2.5 bars of 5/4 at 87.5 BPM. Explain.')
    correct=(f'At {tempo_marking}, the section lasts about 8.571 seconds. '
             'Each quarter-note takes approximately 0.686 seconds. '
             'The full section contains 12.5 quarter-note beats.')
    assert not t.validate_explanation(correct,rows)


def test_tempo_exclusion_does_not_hide_wrong_real_beat_count():
    rows=t.evidence_for_request('Calculate 2.5 bars of 5/4 at 87.5 BPM. Explain.')
    bad='At 87.5 quarter-note BPM, the full section contains 87.5 quarter-note beats.'
    violations=t.validate_explanation(bad,rows)
    assert len(violations)==1 and violations[0].rule=='theory_beats'
    assert '25/2' in violations[0].expected
