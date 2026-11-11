"""Read concrete Studio state without model guessing or a GPU round-trip."""
import re
from app.services.chat import describe_studio
from app.services.lookup_intent import positive_lookup_text

STATE_INTENT = re.compile(
    r'\b(read|report|list|name)\b.{0,100}\b(studio|state|filename|file|eq|gain|playback)\b|'
    r'\b(what|which)\b.{0,70}\b(eq|gain|frequency|filename|loaded file|playback position)\b|'
    r'\b(can you|do you|are you)\b.{0,70}\b(hear|hearing|control|change)\b.{0,70}\b(studio|equalizer|loaded audio)\b|'
    r'\b(supplied|eq)\b.{0,50}\b(setting|state)\b.{0,60}\b(establish|determine)\b.{0,40}\bkey\b', re.I)
GAIN_READ_INTENT = re.compile(
    r'\b(?:is|are)\s+(?:(?:my|the|this|that)\s+)?\d+(?:\.\d+)?\s*k?hz\s+'
    r'(?:(?:eq|band|control|setting)\s+){0,2}(?:a\s+)?(?:cut|boosted|boost|flat)\b', re.I)
ADVICE = re.compile(r'\b(improve|recommend|suggest|diagnose|should|how to|how can)\b', re.I)
PUBLIC_INTENT = re.compile(
    r'\b(search|browse|web|news|releases?|announcements?|published|prices?|charts?|festival|tour|'
    r'newest|latest|versions?|who|when|where)\b|\blook\s+up\b', re.I)
OTHER_TASK = re.compile(r'\b(explain|compare|calculate|spell|draft|write|rewrite|compose|create|plan|critique)\b', re.I)
OTHER_EQ_TASK = re.compile(r'\b(compare|calculate|spell|draft|write|rewrite|compose|create|plan|critique)\b', re.I)
EQ_EFFECT = re.compile(r'\b(eq|equalizer|low[ -]?shelf|high[ -]?shelf|peaking|bell filter)\b', re.I)
EFFECT_QUESTION = re.compile(
    r'\b(?:what|how)\b.{0,55}\b(?:setting|filter|cut|boost|eq|shelf)\b.{0,30}\b(?:do|mean|affect|works?)\b|'
    r'\bexplain\b.{0,35}\b(?:effect|response|eq|shelf|peaking|filter)\b', re.I)
CONTROL_READ = re.compile(
    r'\b(?:what|which|read|report|show|is|are)\b.{0,90}'
    r'\b(?:bypass(?:ed)?|output\s+(?:trim|gain)|playback\s+volume|band\s*#?\s*\d+|'
    r'q\b.{0,35}\d+(?:\.\d+)?\s*k?hz|\d+(?:\.\d+)?\s*k?hz\b.{0,35}\bq)\b', re.I)


def _controls_at(studio, frequency):
    if studio.eq_bands is not None:
        return [(index + 1, band.gain_db, band.q, band.type)
                for index, band in enumerate(studio.eq_bands) if band.frequency_hz == frequency]
    return [(None, value, studio.eq_q, studio.eq_filter_type)
            for hz, value in studio.eq_db.items()
            if re.fullmatch(r'\d+(?:\.\d+)?', hz) and float(hz) == frequency]


def _control_reply(message, studio):
    """Report explicit controls; never infer measured levels from trim values."""
    if not CONTROL_READ.search(message):
        return None
    replies = []
    if re.search(r'\bbypass(?:ed)?\b', message, re.I):
        replies.append('EQ bypass was not supplied.' if studio.eq_bypassed is None else
                       'EQ bypass is on: stored band settings are retained but not applied. Output trim and playback volume remain active.'
                       if studio.eq_bypassed else 'EQ bypass is off: the supplied filter chain is enabled.')
    if re.search(r'\boutput\s+(?:trim|gain)\b', message, re.I):
        replies.append('No output trim was supplied.' if studio.output_gain_db is None else
                       f'The supplied output trim is {studio.output_gain_db:+g} dB; it is not a measured output level or clipping reading.')
    if re.search(r'\bplayback\s+volume\b', message, re.I):
        replies.append('No playback volume was supplied.' if studio.playback_volume is None else
                       f'The supplied playback volume is {studio.playback_volume * 100:g}% of the linear amplitude range; this is separate from output trim.')
    wants_q = bool(re.search(r'\bq\b', message, re.I))
    wants_gain = bool(re.search(r'\b(?:gains?|cut|boost(?:ed)?|flat|changed|adjusted)\b', message, re.I))
    if wants_q or wants_gain:
        targets = []
        indexed = list(dict.fromkeys(int(number) for number in re.findall(r'\bband\s*#?\s*(\d+)\b', message, re.I)))
        for index in indexed:
            if studio.eq_bands is None:
                replies.append(f'Band {index} cannot be identified: no ordered filter chain was supplied.')
            elif not 1 <= index <= len(studio.eq_bands):
                replies.append(f'No band {index} control was supplied.')
            else:
                band = studio.eq_bands[index - 1]
                targets.append((f'Band {index} at {band.frequency_hz:g} Hz', band.gain_db, band.q))
        frequencies = list(dict.fromkeys(re.findall(r'\b(\d+(?:\.\d+)?)\s*(k?hz)\b', message, re.I)))
        for number, unit in frequencies:
            frequency = float(number) * (1000 if unit.casefold() == 'khz' else 1)
            controls = _controls_at(studio, frequency)
            if not controls:
                replies.append(f'No {frequency:g} Hz filter control was supplied.')
            for index, gain, q, _ in controls:
                if index is not None and index in indexed:
                    continue
                label = f'Band {index} at {frequency:g} Hz' if len(controls) > 1 else f'{frequency:g} Hz'
                targets.append((label, gain, q))
        if (not indexed and not frequencies and studio.eq_bands is not None
                and re.search(r'\b(?:bands?|eq|equalizer)\b', message, re.I)):
            changed_only = bool(re.search(r'\b(?:changed|adjusted)\b', message, re.I))
            targets.extend((f'Band {index} at {band.frequency_hz:g} Hz', band.gain_db, band.q)
                           for index, band in enumerate(studio.eq_bands, 1)
                           if not changed_only or band.gain_db != 0)
            if changed_only and not targets:
                replies.append('All eight stored band gains are 0 dB; no cut or boost is selected.')
        for label, gain, q in targets:
            if wants_q:
                replies.append(f'{label}: Q {q:g} (supplied control).'
                               if q is not None else f'{label}: Q was not supplied.')
            if wants_gain:
                replies.append(f'{label}: {gain:+g} dB stored gain (supplied control).')
        if studio.eq_bypassed and wants_gain and not re.search(r'\bbypass(?:ed)?\b', message, re.I):
            replies.append('EQ bypass is on; stored band gains are currently not applied.')
        if targets and re.search(r'\b(?:audio|track|sounds?|hear)\b', message, re.I):
            replies.append('These supplied controls predict processing; they do not measure audio levels, establish musical key or show how the track sounds.')
    return '\n'.join(replies) or None


def _eq_effect_request(text):
    return bool(EQ_EFFECT.search(text) and EFFECT_QUESTION.search(text)
                and not ADVICE.search(text) and not PUBLIC_INTENT.search(text)
                and not OTHER_EQ_TASK.search(text))


def standalone_studio_request(message):
    """Recognize supplied-state reads without suppressing a public subrequest.

    'Current' describes live local controls here, not a current public fact.
    Explicit searches, releases and advice retain their existing routing.
    """
    text = positive_lookup_text(message)
    return bool(_eq_effect_request(text) or (
        (STATE_INTENT.search(text) or GAIN_READ_INTENT.search(text) or CONTROL_READ.search(text)) and not ADVICE.search(text)
        and not PUBLIC_INTENT.search(text) and not OTHER_TASK.search(text)))


def _eq_effect_reply(message, studio):
    """Explain an identifiable supplied control, never infer what was heard.

    The peaking/shelf distinction follows the Web Audio BiquadFilterNode
    definitions; dated primary-source provenance is in evaluation. A shelf's
    transition is smooth, not an equal cut to every frequency below a boundary.
    """
    requested = re.findall(r'\b(\d+(?:\.\d+)?)\s*(k?hz)\b', message, re.I)
    frequencies = list(dict.fromkeys(float(number) * (1000 if unit.casefold() == 'khz' else 1)
                                    for number, unit in requested))
    if not frequencies:
        return None
    named = ('lowshelf' if re.search(r'\blow[ -]?shelf\b', message, re.I) else
             'highshelf' if re.search(r'\bhigh[ -]?shelf\b', message, re.I) else
             'peaking' if re.search(r'\b(peaking|bell)\b', message, re.I) else None)
    filter_type = 'peaking' if studio.eq_bands is not None else studio.eq_filter_type or named
    replies = []
    if named and filter_type and named != filter_type:
        replies.append('The supplied Studio filter type differs from the shelf/bell description in your question; '
                       'I am using the supplied Studio controls.')
    for frequency in frequencies:
        controls = _controls_at(studio, frequency)
        if not controls:
            replies.append(f'No {frequency:g} Hz EQ gain was supplied; I cannot establish that control\'s effect.')
            continue
        if len(controls) > 1:
            replies.append(f'Multiple supplied filters share {frequency:g} Hz: ' + '; '.join(
                f'band {index} {gain:+g} dB, Q {q:g}' for index, gain, q, _ in controls)
                + '. The combined response comes from the whole chain, not a single band setting.')
            continue
        _, value, q, _ = controls[0]
        label = f'{frequency:g} Hz'; gain = f'{value:+g} dB'
        if filter_type is None:
            replies.append(f'{label} is set to {gain}. Filter type was not supplied: a bell affects a band '
                           'around its centre; a shelf approaches its gain on one side through a smooth transition. '
                           'The gain and frequency alone do not identify which response applies.')
        elif value == 0:
            replies.append(f'The supplied {label} {filter_type} gain is 0 dB, so that filter applies no '
                           'gain change; other filters and processing may still affect the signal.')
        elif filter_type == 'peaking':
            width = f' The supplied Q is {q:g}; Q controls bandwidth.' if q is not None else ' Its bandwidth depends on Q, which was not supplied.'
            replies.append(f'The supplied {label} peaking (bell) filter has {gain} gain at its centre, '
                           'tapering toward 0 dB away from the centre. It does not change every frequency '
                           f'below {label} equally.' + width)
        else:
            low = filter_type == 'lowshelf'
            side, other = ('below', 'above') if low else ('above', 'below')
            name = 'low shelf' if low else 'high shelf'
            attribution = 'supplied' if studio.eq_filter_type else 'described'
            replies.append(f'The {attribution} {label} {name} approaches {gain} well {side} its transition '
                           f'and approaches 0 dB well {other} it. Gain changes smoothly around {label}; '
                           f'it is not {gain} at every frequency {side} {label}. The exact transition depends '
                           'on the filter implementation.')
    if not replies:
        return None
    if studio.eq_bypassed:
        replies.append('EQ bypass is on, so these retained filter settings are currently not applied.')
    replies.append('These controls do not establish what the track sounds like; compare bypass and enabled '
                   'on the same passage, using downstream output trim to match perceived loudness.')
    return '\n'.join(replies)


def try_studio_state(message, studio):
    message = positive_lookup_text(message)
    if studio is None:
        return None
    if standalone_studio_request(message):
        control_reply = _control_reply(message, studio)
        if control_reply is not None:
            return control_reply
    if _eq_effect_request(message):
        return _eq_effect_reply(message, studio)
    gain_read = bool(GAIN_READ_INTENT.search(message))
    # Read the supplied signed control; do not turn an effect/advice/public
    # subtask into a state-only answer merely because it mentions cut/boost.
    if gain_read and not standalone_studio_request(message):
        return None
    if ADVICE.search(message) or not (STATE_INTENT.search(message) or gain_read):
        return None
    # A question about one control needs that supplied value, not an unrelated
    # filename, invented measurement, public lookup or a broad capability pitch.
    requested = re.findall(r'\b(\d+(?:\.\d+)?)\s*(k?hz)\b', message, re.I)
    if (requested and (gain_read or re.search(r'\b(eq|gain|setting|frequency)\b', message, re.I))
            and not re.search(r'\b(filename|loaded file|playback|bpm|tempo|key|hear|control)\b', message, re.I)
            and standalone_studio_request(message)):
        replies = []
        for number, unit in requested:
            frequency = float(number) * (1000 if unit.casefold() == 'khz' else 1)
            label = f'{frequency:g} Hz'
            controls = _controls_at(studio, frequency)
            if len(controls) > 1:
                replies.extend(f'Band {index} at {label}: {value:+g} dB (supplied Studio setting).'
                               for index, value, _, _ in controls)
                continue
            value = controls[0][1] if controls else None
            gain = (f'{value:+.1f}' if round(value, 1) == value else f'{value:+g}') if value is not None else None
            direction = ('flat' if value == 0 else
                         f'a {abs(value):g} dB {"cut" if value < 0 else "boost"}') if value is not None else None
            supplied = f'{direction}; supplied Studio setting' if gain_read and direction else 'supplied Studio setting'
            replies.append(f'{label} EQ: {gain} dB ({supplied}).'
                           if value is not None else f'No {label} EQ setting was supplied.')
        if studio.eq_bypassed:
            replies.append('EQ bypass is on; these stored gains are not currently applied.')
        return '\n'.join(dict.fromkeys(replies))
    description = describe_studio(studio).replace(
        'Analysis is not available yet; do not guess BPM, key or loudness.',
        'Analysis is not available yet, so BPM, key and loudness are unknown.')
    return (description + '\n\nI receive these supplied settings and analysis estimates; '
            'I do not directly hear this track or control the Studio. EQ settings alone cannot determine '
            'its musical key. I can suggest changes for you to apply.')
