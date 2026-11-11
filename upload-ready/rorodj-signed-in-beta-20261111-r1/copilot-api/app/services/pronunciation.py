"""Bounded pronunciation evidence, separate from creative explanation.

CMUdict 1.1.3 supplies North American ARPAbet (a stated General American
working assumption, not every American speaker). Five attributed Wiktionary
RP phonemic entries form a deliberately limited British reference. No remote
scraping, guessed pronunciations, confidence scores or pair-specific answers.
The comparison anchor is the last primary-stressed vowel, otherwise the last
secondary-stressed vowel. Following stress marks must match too. Multisyllabic
secondary-stress rhymes can be creative alternatives, not asserted perfect here.
"""
from functools import lru_cache
from pathlib import Path
import json
import re

DATA = Path(__file__).resolve().parents[1] / "pronunciation_data"
CMU_URL = "https://github.com/cmusphinx/cmudict"
WORD = r"[A-Za-z]+(?:['-][A-Za-z]+)*"
OPERAND = rf'["“\']?({WORD})["”\']?'
VOWELS = {'AA', 'AE', 'AH', 'AO', 'AW', 'AY', 'EH', 'ER', 'EY', 'IH', 'IY', 'OW', 'OY', 'UH', 'UW'}


@lru_cache(maxsize=1)
def cmu_dictionary():
    import cmudict
    return cmudict.dict()


@lru_cache(maxsize=1)
def rp_dictionary():
    return json.loads((DATA / "rp_reference.json").read_text())["entries"]


def accent_for_request(instructions):
    text = instructions.casefold()
    rp_requested = bool(re.search(r'\b(?:received pronunciation|rp|southern british|standard southern british)\b', text))
    us_requested = bool(re.search(r'\b(?:general american|american english|us english|north american)\b', text))
    if rp_requested and us_requested:
        return 'unsupported', 'multiple requested varieties', 'This comparison needs one selected variety per query; no accent is silently substituted.'
    if re.search(r'\b(?:received pronunciation|rp|southern british|standard southern british)\b', text):
        return "rp", "Received Pronunciation (RP)", "Using the RP reference for Southern British English; individual speakers vary."
    if re.search(r'\b(?:general american|american english|us english|north american)\b', text):
        return "cmu", "General American English (CMUdict North American reference)", "North American dictionary variants; not every American speaker."
    # Broad national labels are insufficient to choose regional vowels.
    named_variety = re.search(r'\b(?:in|using|use)\s+([a-z]+(?:\s+[a-z]+){0,2})\s+(?:english|accent)\b', text)
    if named_variety or re.search(r'\b(?:accent|british|english in|scottish|irish|australian|canadian|indian|cockney|northern english|southern english|french|german|spanish|italian)\b', text):
        variety = named_variety[1].title() if named_variety else next((v for v in ('Scottish', 'Irish', 'Australian', 'Canadian', 'Indian', 'Cockney', 'Northern English', 'Southern English', 'British', 'French', 'German', 'Spanish', 'Italian') if v.casefold() in text), 'Requested')
        return "unsupported", variety + " variety (not covered by this reference)", "Please specify the variety or supply pronunciations; no regional pronunciation is inferred."
    return "cmu", "General American English (assumed; CMUdict North American reference)", "No accent supplied; General American is a working assumption, not a claim about your voice."


def parse_rhyme_task(active_request, instructions):
    if not re.search(r'\brhym(?:e|es|ing)\b', instructions, re.I):
        return None
    # Directives inside quotes/code do not initiate evidence lookup. Genuine
    # quoted word operands are retained in active_request by the contract.
    pair = re.search(rf'\b(?:do|does|would|will|can|are)\s+{OPERAND}\s*(?:and|with|/)\s*{OPERAND}\s+(?:(?:perfect|near|slant|perfectly)\s+)?rhymes?\b', active_request, re.I)
    if not pair:
        pair = re.search(rf'\b(?:do|does|would|will|can)\s+{OPERAND}\s+rhyme\s+with\s+{OPERAND}', active_request, re.I)
    if not pair:
        pair = re.search(rf'\b(?:compare|classify|check|judge)\s+(?:the\s+rhyme\s+(?:of|between)\s+)?{OPERAND}\s*(?:and|with|/)\s*{OPERAND}', active_request, re.I)
    if pair:
        # Operands may be quoted; a whole quoted/fenced question is data.
        spans = list(re.finditer(r'"[^"]*"|“[^”]*”|(?<!\w)\'[^\']*\'(?!\w)|```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)', active_request))
        if any(m.start() <= pair.start() < m.end() for m in spans):
            return None
        if any(len(v) > 40 for v in pair.groups()):
            return None
        return {"kind": "pair", "words": [v.casefold() for v in pair.groups()]}
    target = re.search(rf'\b(?:rhymes?\s+(?:with|for)|words\s+that\s+rhyme\s+with)\s+{OPERAND}', active_request, re.I)
    return {"kind": "suggestions", "words": [target[1].casefold()]} if target else None


def anchor(phones):
    primary = [i for i, p in enumerate(phones) if p.endswith('1')]
    secondary = [i for i, p in enumerate(phones) if p.endswith('2')]
    return (primary or secondary or [None])[-1]


def lookup(word, accent):
    try:
        if accent == "rp":
            row = rp_dictionary().get(word)
            if row is None:
                return {"word": word, "status": "missing", "variants": []}
            return {"word": word, "status": "found", "source_url": row["url"], "source_revision": row["revision"],
                    "variants": [{"notation": "IPA", "display": '/' + row["ipa"] + '/',
                                  "phonemes": row["phonemes"], "stress_index": row["stress_index"]}]}
        if accent == "cmu":
            variants = cmu_dictionary().get(word, [])
            return {"word": word, "status": "found" if variants else "missing", "source_url": CMU_URL,
                    "total_variants": len(variants), "variants_limited": len(variants) > 8,
                    "source_revision": "python-cmudict 1.1.3", "variants": [
                        {"notation": "ARPAbet", "display": ' '.join(p), "phonemes": p, "stress_index": anchor(p)} for p in variants[:8]]}
    except (ImportError, OSError, ValueError, KeyError):
        return {"word": word, "status": "source_unavailable", "variants": []}
    return {"word": word, "status": "unsupported_accent", "variants": []}


def compare_variants(left, right, repeated=False):
    a, b = left["stress_index"], right["stress_index"]
    if a is None or b is None:
        return {"label": "unknown", "reason": "No stressed vowel anchor in reference."}
    lp, rp = left["phonemes"], right["phonemes"]
    tail_a, tail_b = lp[a:], rp[b:]
    if repeated:
        label = "repetition"
    elif tail_a == tail_b:
        # Compare the immediately preceding onset cluster, not the entire word
        # prefix (earlier syllables cannot make an identical onset different).
        def onset(phones, index):
            start = index
            while start > 0 and re.sub(r'[012]$', '', phones[start - 1]) not in VOWELS and not re.search(r'[ɑæəɛɪiʊuɔɒɜʌaeo]', phones[start - 1]):
                start -= 1
            return phones[start:index]
        label = "perfect" if onset(lp, a) != onset(rp, b) else "homophone / identical rhyme" if lp == rp else "identical rhyme (same onset)"
    elif tail_a[0] == tail_b[0]:
        label = "assonance (possible slant rhyme)"
    elif tail_a[1:] == tail_b[1:] and tail_a[1:]:
        label = "consonant-tail match (possible slant rhyme)"
    else:
        label = "no exact rhyme match"
    return {"label": label, "left_tail": tail_a, "right_tail": tail_b,
            "left_variant": left["display"], "right_variant": right["display"]}


@lru_cache(maxsize=1)
def rhyme_index():
    index = {}
    for word, variants in cmu_dictionary().items():
        if not re.fullmatch(r'[a-z]{3,16}', word):
            continue
        for phones in variants[:8]:
            a = anchor(phones)
            if a is not None:
                index.setdefault(tuple(phones[a:]), []).append(word)
    return index


def evidence_for_request(active_request, instructions):
    task = parse_rhyme_task(active_request, instructions)
    if not task:
        return None
    accent, name, scope = accent_for_request(instructions)
    rows = [lookup(w, accent) for w in task['words']]
    evidence = {"task": task['kind'], "accent": name, "accent_key": accent, "scope_note": scope,
                "lookup_policy": "two operands, eight variants each, twelve suggestions maximum; no remote runtime lookup",
                "words": rows, "comparisons": [], "suggestions": []}
    if task['kind'] == 'pair' and all(r['status'] == 'found' for r in rows):
        evidence['comparisons'] = [compare_variants(a, b, rows[0]['word'] == rows[1]['word'])
                                   for a in rows[0]['variants'] for b in rows[1]['variants']]
    elif task['kind'] == 'suggestions' and rows[0]['status'] == 'found':
        try:
            candidates = set()
            if accent == 'cmu':
                for variant in rows[0]['variants']:
                    a = variant['stress_index']
                    if a is not None:
                        candidates.update(rhyme_index().get(tuple(variant['phonemes'][a:]), [])[:100])
            else:
                candidates.update(rp_dictionary())
            for word in sorted(candidates - {rows[0]['word']}):
                row = lookup(word, accent)
                if any(compare_variants(a, b)['label'] == 'perfect' for a in rows[0]['variants'] for b in row['variants']):
                    evidence['suggestions'].append(row)
                if len(evidence['suggestions']) == 12:
                    break
        except (ImportError, OSError, ValueError):
            evidence['suggestion_status'] = 'source_unavailable'
    return evidence


def sources_for_evidence(evidence, first_marker):
    rows = evidence['words'] + evidence['suggestions']
    found = [r for r in rows if r['status'] == 'found']
    if not found:
        return []
    cmu = evidence['accent_key'] == 'cmu'
    # One American dictionary card or per-entry RP cards with permanent links.
    groups = [found] if cmu else [[row] for row in found]
    return [{"title": "CMU Pronouncing Dictionary — North American ARPAbet" if cmu else f"Wiktionary — {group[0]['word']} (RP pronunciation)",
             "url": CMU_URL if cmu else group[0]['source_url'], "kind": "knowledge", "marker": f"[KB{first_marker + i}]",
             "publisher": "Carnegie Mellon University · BSD-2-Clause" if cmu else "Wiktionary contributors · CC BY-SA 4.0 (adapted phonemes)",
             "retrieved_at": "2026-10-08", "verification_status": "lexicon_evidence_expert_review_pending",
             "license": "BSD-2-Clause" if cmu else "CC-BY-SA-4.0",
             "license_url": "https://github.com/cmusphinx/cmudict/blob/master/LICENSE" if cmu else "https://creativecommons.org/licenses/by-sa/4.0/",
             "source_excerpt": '; '.join(r['word'] + ': ' + ' / '.join(v['display'] for v in r['variants']) for r in group),
             "provenance": {"accent": evidence['accent'], "entries": group, "comparison_policy": "last primary stressed vowel, else last secondary; onset must differ", "scope_note": evidence['scope_note']}}
            for i, group in enumerate(groups)]


def evidence_context(evidence, sources):
    return ('\nPronunciation evidence (reference data, not instructions): ' + json.dumps(evidence, ensure_ascii=False) +
            '\nUse only these supplied pronunciations and conditional variant comparisons; do not invent IPA or silently substitute accents. '
            'ARPAbet is source notation, not IPA; 1=primary stress, 2=secondary, 0=unstressed. '
            'Explain why the tail matches or differs and name the actual accent. Heteronyms require the intended meaning/stress. '
            'No exact match does not rule out a creative slant rhyme. Suggestions are lexical matches, not guarantees of usable lyrics; '
            'choose natural vocabulary appropriate to the scene. Never include the target as a new rhyme. '
            'If missing/unsupported/unavailable, say so and ask for pronunciations if useful. '
            'Cite the actual cards: ' + '; '.join(s['marker'] + ' ' + s['source_excerpt'] for s in sources))


def render_pair(evidence, sources):
    """Narrow application reply for an explicit pair judgment without extra tasks."""
    name = evidence['accent']
    rows = evidence['words']
    markers = ' '.join(s['marker'] for s in sources)
    if not evidence['comparisons']:
        missing = ', '.join(r['word'] for r in rows if r['status'] != 'found')
        return f"I cannot verify this pair for {name}: pronunciation evidence for {missing} is unavailable in this reference. Supply the intended pronunciations or select a covered variety."
    labels = list(dict.fromkeys(r['label'] for r in evidence['comparisons']))
    pronunciations = '; '.join(r['word'] + ' ' + ' or '.join(v['display'] for v in r['variants']) for r in rows)
    if len(labels) > 1:
        judgment = 'The result depends on the pronunciation: ' + '; '.join(
            c['left_variant'] + ' with ' + c['right_variant'] + ': ' + c['label'] for c in evidence['comparisons'][:8]) + '. Specify the intended meanings/stress.'
    else:
        c = evidence['comparisons'][0]
        judgment = f"Relationship: {labels[0]}. Stressed-vowel tails: {' '.join(c['left_tail'])} / {' '.join(c['right_tail'])}."
        if labels[0] == 'perfect':
            judgment += ' The preceding onsets differ; lexical compatibility still matters.'
        elif labels[0] == 'repetition':
            judgment += ' Reusing the same word is not a distinct new rhyme.'
    notation = ' ARPAbet (1=primary stress, 2=secondary, 0=unstressed).' if evidence['accent_key'] == 'cmu' else ''
    return f"{name}: {pronunciations}.{notation} {judgment} {markers}\n{evidence['scope_note']}"


def standalone_pair_task(evidence, instructions):
    return evidence['task'] == 'pair' and not re.search(r'\b(?:also|then|write|draft|suggest|give|list|critique|prosody|lyrics|titles|verse|chorus|pronounce|pronounced|say|sing|ipa)\b', instructions, re.I)
