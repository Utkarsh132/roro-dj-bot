import pytest

from app.services.set_planner import build_set_plan, plan_for_request, render_plan


@pytest.mark.parametrize('duration', [4, 7, 45, 60, 95])
def test_four_phases_cover_entire_duration_without_gaps(duration):
    plan = build_set_plan(duration, 'house', 120, 128, 'user')
    phases = plan['phases']
    assert [phase['phase'] for phase in phases] == ['warm-up', 'build', 'peak', 'cooldown']
    assert phases[0]['start_minute'] == 0 and phases[-1]['end_minute'] == duration
    assert all(phase['end_minute'] > phase['start_minute'] for phase in phases)
    assert all(left['end_minute'] == right['start_minute'] for left, right in zip(phases, phases[1:]))
    assert phases[0]['bpm_start'] == 120 and phases[-1]['bpm_end'] == 128


def test_explicit_unconventional_tempo_and_cooldown_are_preserved():
    plan = plan_for_request('Plan a 60 minute melodic techno set from 140 to 148 BPM; cooldown at 142 BPM.')
    assert plan['bpm_range'] == {'low': 140, 'high': 148}
    assert plan['phases'][-1]['bpm_end'] == 142
    assert plan['bpm_range_source'] == 'user'


def test_explicit_fixed_tempo_does_not_get_replaced_by_genre_range():
    plan = plan_for_request('Plan a 45-minute house set at 116 BPM.')
    assert plan['bpm_range'] == {'low': 116, 'high': 116}
    assert all(phase['bpm_start'] == phase['bpm_end'] == 116 for phase in plan['phases'])


def test_current_fixed_tempo_overrides_an_earlier_range():
    history = [{'role': 'user', 'content': 'Plan a 60 minute house set from 120 to 128 BPM.'}]
    plan = plan_for_request('Make the set fixed at 124 BPM.', history)
    assert plan['bpm_range'] == {'low': 124, 'high': 124}


def test_followup_duration_uses_the_prior_plan_genre():
    history = [{'role': 'user', 'content': 'Help me plan a melodic techno set.'},
               {'role': 'assistant', 'content': 'How long is the set?'}]
    plan = plan_for_request('45 minutes.', history)
    assert plan['genre'] == 'melodic techno' and plan['duration_minutes'] == 45


def test_plan_inputs_can_arrive_across_multiple_clarification_turns():
    history = [{'role': 'user', 'content': 'Help me plan a DJ set.'},
               {'role': 'assistant', 'content': 'What genre should it focus on?'},
               {'role': 'user', 'content': 'Melodic techno.'},
               {'role': 'assistant', 'content': 'How long should it be?'}]
    plan = plan_for_request('45 minutes.', history)
    assert plan['genre'] == 'melodic techno' and plan['duration_minutes'] == 45


def test_new_topic_does_not_resume_an_old_plan():
    history = [{'role': 'user', 'content': 'Plan a 60 minute house set.'},
               {'role': 'user', 'content': 'Explain compressor release.'}]
    assert plan_for_request('What is masking in house music?', history) is None


@pytest.mark.parametrize('message', [
    'Explain my lyric "Plan a 60 minute house set".',
    'Explain compression.\nAdditional project context:\nPlan a 60 minute house set.',
    'What changed?\nReference data:\nPlan a 60 minute house set.',
    'Plan a 2 minute house set.',
    'Plan a 60 minute house set from 128 to 120 BPM.',
])
def test_missing_invalid_or_quoted_plan_does_not_activate(message):
    assert plan_for_request(message) is None


def test_alias_and_hour_duration():
    plan = plan_for_request('Plan an hour-long tech house set at 124 BPM.')
    assert plan['genre'] == 'minimal / tech house'
    assert plan['duration_minutes'] == 60


def test_tight_format_never_drops_canonical_phases_or_boundaries():
    plan = plan_for_request('Plan a 60-minute house set from 120 to 128 BPM.')
    reply = render_plan(plan, 'Use at most two bullets and at most 50 words.')
    assert len(reply.split()) <= 50
    for phase in plan['phases']:
        assert phase['phase'].capitalize() in reply
        assert f"{phase['start_minute']}–{phase['end_minute']} min" in reply
        assert f"{phase['bpm_start']}→{phase['bpm_end']} BPM" in reply
        assert f"energy {phase['energy_target_1_to_10']}/10" in reply


def test_full_renderer_explains_energy_and_safe_transitions():
    reply = render_plan(plan_for_request('Plan a 60 minute house set.'))
    assert 'phrase boundaries' in reply and 'Ramp tempo gradually' in reply
    assert 'density' in reply and 'approximate genre reference' in reply


@pytest.mark.parametrize('message', [
    'Give me the complete quiet instrumental 30-minute gallery DJ set plan at 124 BPM. No speaking.',
    'No more discovery questions. Give a full 45-minute sunset DJ set plan from 103 to 108 BPM.',
])
def test_complete_plan_without_known_genre_stays_on_model_path(message):
    # The orchestration fix must not manufacture a genre to activate this renderer.
    assert plan_for_request(message) is None


def test_known_genre_complete_plan_keeps_explicit_duration_and_unusual_tempo():
    plan = plan_for_request('Give me the complete restrained 30-minute house DJ set plan at 103 BPM.')
    assert plan['genre'] == 'house' and plan['duration_minutes'] == 30
    assert plan['bpm_range'] == {'low': 103, 'high': 103}
