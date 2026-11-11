"""Build a tagged, leakage-audited candidate instruction dataset for LoRA fine-tuning.

Theory and tempo answers are computed by app.services.theory, so they are correct by construction.
v2 adds: honesty about unknown tracks, studio-context awareness, set planning without invented
tracks, transposition for singers, and an 80/10/10 split plus a paraphrased "hard" test set.

Run from backend/:  python -m training.build_dataset [--out training/data_candidate]
The existing training/data directory is intentionally preserved as run history.
"""
import argparse
import hashlib
import json
import random
import re
from collections import Counter, defaultdict
from pathlib import Path

from app.services.theory import (
    camelot_to_key,
    chord_root_in_key,
    chord_symbol_in_key,
    chord_symbol_notes,
    compatible_keys,
    diatonic_chords,
    percent_change,
    parse_chord_symbol,
    pitch_class,
    scale_notes,
    semitones_for_tempo_change,
)
from app.services.knowledge import GENRE_FACTS

OUT = Path(__file__).parent / "data_candidate"
SYSTEM = (
    "You are roroDJ, a music copilot for DJs, singers, producers and musicians. "
    "Be accurate, concise, and say when you do not know."
)
ROOTS = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]
CODES = [f"{n}{l}" for n in range(1, 13) for l in "AB"]


def name(code: str) -> str:
    root, mode = camelot_to_key(code)
    return f"{code} ({root} {mode})"


def example(user: str, assistant: str, category: str, concept_id: str, template_id: str,
            system: str = SYSTEM) -> dict:
    """Attach explicit evaluation metadata; MLX-LM reads messages and ignores these tags."""
    return {
        "category": category,
        "concept_id": concept_id,
        "template_id": template_id,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
            {"role": "assistant", "content": assistant},
        ],
    }


def camelot_answer(code: str) -> str:
    c = compatible_keys(code)
    return (
        f"{name(code)} mixes cleanly into:\n"
        f"- {name(c['relative'])}: relative major/minor, same notes\n"
        f"- {name(c['up_one'])}: energy up, one step clockwise\n"
        f"- {name(c['down_one'])}: energy down, one step counter-clockwise\n"
        f"Staying on {code} is also safe."
    )


def chord_answer(chord: str, root: str, mode: str) -> str:
    notes = " ".join(scale_notes(root, mode))
    chord_root, quality, _tones = parse_chord_symbol(chord)
    chord_notes = chord_symbol_notes(chord)
    scale_pitches = {pitch_class(note) for note in scale_notes(root, mode)}
    outside = [note for note in chord_notes if pitch_class(note) not in scale_pitches]
    name = f"{chord_root} {quality}"
    rendered = " ".join(chord_notes)
    if chord_symbol_in_key(chord, root, mode):
        return f"Yes. {name} ({rendered}) is fully diatonic to {root} {mode}; its notes are in the scale ({notes})."
    if chord_root_in_key(chord_root, root, mode):
        return (f"No. {name} ({rendered}) is not fully diatonic to {root} {mode}: "
                f"its root is in the scale, but {' '.join(outside)} is not. Scale: {notes}.")
    return f"No. {name} ({rendered}) has its root outside {root} {mode}. Scale: {notes}."


def tempo_answer(a: int, b: int) -> str:
    pct, semis = percent_change(a, b), semitones_for_tempo_change(a, b)
    direction = "up" if b > a else "down"
    tip = "Smooth enough for a long blend." if abs(pct) <= 6 else "Use a short blend, a breakdown, or a filter transition."
    return f"That is a {abs(pct):.1f}% tempo change {direction}, about {abs(semis):.2f} semitones if the pitch follows the speed. {tip}"


# ---------- theory (v1) ----------
def camelot_examples() -> list[dict]:
    rows = []
    for code in CODES:
        templates = (
            f"My track is in {code}. Which keys can I mix into?",
            f"What are the harmonic mixing options for {code}?",
            f"Currently playing {code}. Which keys work next?",
            f"What keys are compatible with {code}?",
            f"Camelot {code}: what can I mix into?",
            f"Which tracks fit after a {code} track, key-wise?",
        )
        for i, q in enumerate(templates):
            rows.append(example(q, camelot_answer(code), "camelot", code, f"camelot_compat_{i}"))
        root, mode = camelot_to_key(code)
        rows.append(example(f"What is the Camelot code for {root} {mode}?",
                            f"{root} {mode} is {code} on the Camelot wheel.", "camelot", code, "key_to_camelot"))
        rows.append(example(f"What key is {code}?", f"{code} is {root} {mode}.", "camelot", code, "camelot_to_key"))
    return rows


def scale_examples() -> list[dict]:
    rows = []
    for root in ROOTS:
        for mode in ("major", "minor"):
            notes = " ".join(scale_notes(root, mode))
            chords = ", ".join(f"{num} {ch}" for num, ch in diatonic_chords(root, mode))
            concept = f"{root}_{mode}"
            rows.append(example(f"What notes are in {root} {mode}?", f"{root} {mode}: {notes}.", "scale", concept, "scale_notes"))
            rows.append(example(f"Give me the diatonic chords in {root} {mode}.", f"{root} {mode}: {chords}.", "scale", concept, "diatonic_chords"))
    return rows


def chord_check_examples() -> list[dict]:
    rows = []
    qualities = (("", "major"), ("m", "minor"))
    # Sample four chord roots per key while balancing coverage across the full
    # root set. Deterministic routing owns exhaustive lookup coverage; training
    # should learn the distinction without dominating the rest of the data.
    for root in ROOTS:
        for mode in ("major", "minor"):
            key_index_in_all = (ROOTS.index(root) * 2) + (mode == "minor")
            selected_roots = [ROOTS[(key_index_in_all + step * 3) % len(ROOTS)] for step in range(4)]
            for chord_root in selected_roots:
                for suffix, quality in qualities:
                    chord = chord_root + suffix
                    phrase_templates = (
                        "My track is in {root} {mode}. Is a {chord} {quality} chord in key?",
                        "Is a {chord} {quality} chord in {root} {mode}?",
                        "For a song in {root} {mode}, are all tones of {chord} {quality} inside the scale?",
                    )
                    for template_id, template in enumerate(phrase_templates):
                        q = template.format(root=root, mode=mode, chord=chord_root, quality=quality)
                        concept = f"{root}_{mode}__{chord}"
                        rows.append(example(q, chord_answer(chord, root, mode), "chord_check", concept,
                                            f"chord_quality_{template_id}"))
    return rows


def tempo_examples(rng: random.Random) -> list[dict]:
    rows = []
    templates = (
        "I want to go from {a} BPM to {b} BPM. How big is the change?",
        "If I pitch a track from {a} to {b} BPM, what percent and semitone shift is that?",
        "Calculate the tempo jump: {a} BPM into {b} BPM.",
        "How much faster or slower is {a} BPM to {b} BPM, in percent?",
    )
    for i in range(200):
        a = rng.randrange(100, 150, 2)
        b = a + rng.choice((-8, -6, -4, -2, 2, 4, 6, 8))
        template_id = i % len(templates)
        q = templates[template_id].format(a=a, b=b)
        rows.append(example(q, tempo_answer(a, b), "tempo", f"{a}_to_{b}", f"tempo_math_{template_id}"))
    return rows


# ---------- new in v2 ----------
SYL_A = ["Neon", "Velvet", "Midnight", "Static", "Golden", "Hollow", "Crystal", "Silent", "Electric", "Lunar", "Paper", "Cobalt"]
SYL_B = ["Echoes", "Signals", "Gardens", "Drift", "Horizon", "Pulse", "Mirrors", "Tides", "Circuits", "Rooms", "Skies", "Letters"]
ARTISTS = ["Kaito Verr", "Mira Lenz", "DJ Halcyon", "Olu Brandt", "Sera Quill", "Tomas Reyn", "Nia Voss", "Axel Moray"]


def unknown_track_examples(rng: random.Random) -> list[dict]:
    rows = []
    qs = [
        "What is the exact BPM and key of '{t}' by {a}?",
        "Give me the Camelot code for '{t}' by {a}.",
        "Which tracks mix well with '{t}' by {a}? Name three.",
        "What year did {a} release '{t}' and what label?",
    ]
    for _ in range(40):
        t = f"{rng.choice(SYL_A)} {rng.choice(SYL_B)}"
        a = rng.choice(ARTISTS)
        template_id = rng.randrange(len(qs))
        q = qs[template_id].format(t=t, a=a)
        ans = (
            f"I cannot verify '{t}' by {a}, so I will not guess its BPM, key, or release details. "
            "Check it in Rekordbox, Traktor, or Mixed In Key after analysis, or on Beatport or Discogs. "
            "If you tell me the BPM and key, I can work out which keys and tempos mix with it."
        )
        rows.append(example(q, ans, "unknown_track", f"{t}_{a}", f"unknown_track_{template_id}"))
    return rows


def studio_context_examples(rng: random.Random) -> list[dict]:
    rows = []
    qs = ["How should I EQ this mix?", "Give me quick mastering advice.", "Is this ready to send to a label?", "What should I fix first?"]
    for _ in range(45):
        peak = round(rng.uniform(-6.0, 0.0), 1)
        clip = round(rng.choice([0.0, 0.0, 0.0, 0.2, 0.5, 1.0, 1.5, 2.5, 4.0]), 1)
        bpm = rng.randrange(118, 140, 2)
        ctx = f"Studio context: tempo {bpm} BPM, peak {peak} dBFS, clipping {clip}% of samples."
        template_id = rng.randrange(len(qs))
        q = qs[template_id]
        if clip >= 0.1:
            ans = (
                f"Fix the clipping first: {clip}% of samples are clipped at a peak of {peak} dBFS. "
                "Lower the master or channel gain by 2 to 3 dB, check for a limiter or saturator pushing the level, then re-bounce. "
                "EQ and mastering decisions are unreliable while the signal is distorted."
            )
        elif peak > -1.0:
            ans = (
                f"No clipping is reported, but the peak of {peak} dBFS leaves little headroom. "
                "Pull the mix down to about -6 dBFS before mastering, then EQ with gentle moves of 1 to 3 dB."
            )
        else:
            ans = (
                f"The levels look healthy: no clipping and a peak of {peak} dBFS. "
                "Move on to tone: high-pass non-bass elements, check the low-mid area around 200 to 400 Hz for mud, and compare against a reference track."
            )
        concept = f"{bpm}_{peak}_{clip}"
        rows.append(example(f"{ctx}\n\n{q}", ans, "studio_context", concept, f"studio_advice_{template_id}"))
    return rows


GENRES = {
    genre: (int(match.group(1)), int(match.group(2)))
    for genre, reference in GENRE_FACTS.items()
    if (match := re.search(r"(\d{2,3})\s*[-–]\s*(\d{2,3})\s*BPM", reference, re.IGNORECASE))
}


def set_plan_examples(rng: random.Random) -> list[dict]:
    rows = []
    for genre, (lo, hi) in GENRES.items():
        for minutes in (30, 60, 90):
            w, b, p = round(minutes * 0.25), round(minutes * 0.25), round(minutes * 0.35)
            c = minutes - w - b - p
            span = hi - lo
            ans = (
                f"{minutes}-minute {genre} set plan ({lo} to {hi} BPM):\n"
                f"- 0 to {w} min, warm-up: {lo} to {lo + span // 3} BPM, minimal drums, long blends\n"
                f"- {w} to {w + b} min, build: {lo + span // 3} to {lo + 2 * span // 3} BPM, add percussion and melody\n"
                f"- {w + b} to {w + b + p} min, peak: {lo + 2 * span // 3} to {hi} BPM, your strongest tracks\n"
                f"- {w + b + p} to {minutes} min, cool-down: drop back toward {lo + span // 3} BPM\n"
                "Keep keys within one Camelot step between tracks. I will not name specific tracks I cannot verify, so tell me what is in your crate and I will order it."
            )
            concept = f"{genre}_{minutes}"
            rows.append(example(f"Plan a {minutes} minute {genre} set.", ans, "set_plan", concept, "set_plan_direct"))
            rows.append(example(f"I have a {minutes} min slot, {genre}. How should I structure it?", ans,
                                "set_plan", concept, "set_plan_slot"))
    return rows


def transpose_examples(rng: random.Random) -> list[dict]:
    rows = []
    templates = (
        "I sing a song in {root} {mode} but it is too {pitch}; move it {n} semitones {direction}.",
        "Transpose {root} {mode} {n} semitones {direction} for my range; it feels too {pitch}.",
        "What key is {n} semitones {direction} from {root} {mode}? The original feels too {pitch}.",
        "Shift this {root} {mode} song {n} semitones {direction}; it is too {pitch} for me.",
    )
    for i in range(80):
        root, mode = rng.choice(ROOTS), rng.choice(("major", "minor"))
        n = rng.choice([-5, -4, -3, -2, -1, 1, 2, 3, 4, 5])
        new = ROOTS[(ROOTS.index(root) + n) % 12]
        direction = "up" if n > 0 else "down"
        pitch = "low" if n > 0 else "high"
        template_id = i % len(templates)
        q = templates[template_id].format(root=root, mode=mode, pitch=pitch,
                                          n=abs(n), direction=direction)
        ans = (
            f"{abs(n)} semitone{'s' if abs(n) != 1 else ''} {direction} from {root} {mode} is {new} {mode}. "
            f"New scale: {' '.join(scale_notes(new, mode))}. Re-check the highest and lowest notes of the melody in the new key."
        )
        rows.append(example(q, ans, "transpose", f"{root}_{mode}_{n}", f"transpose_{template_id}"))
    return rows


def role_and_honesty_examples() -> list[dict]:
    pairs = [
        ("Warm up my voice before a gig.", "Five minutes is enough: slow lip trills up and down a fifth, gentle sirens, then a few easy scales in the middle of your range. Hydrate, avoid pushing volume early, and stop if anything feels strained. I am not a vocal coach, so see one for persistent hoarseness."),
        ("Can you hear my track?", "No. I cannot hear audio unless the studio analysis gives me numbers such as BPM, key, peak level, or clipping. Run the analysis and I will work from those."),
        ("Is this track going to be a hit?", "I cannot predict that honestly. I can check structure, key, tempo, and mix levels against the genre, which are things you can act on."),
        ("What will the BPM of the next big genre be?", "I do not know, and I would be guessing. I can tell you the typical BPM ranges of current genres if that helps."),
        ("Who is the best DJ ever?", "There is no objective answer. Tell me the genre or era you care about and I can describe influential DJs and what they were known for."),
        ("How do I stop my kick and bass clashing?", "Pick one to own the sub range: high-pass the bass above the kick fundamental or sidechain the bass to the kick. Check the low end in mono, and cut 1 to 3 dB where they overlap, often 50 to 100 Hz."),
        ("Beginner: what should I buy first for DJing?", "A pair of closed headphones and a basic controller or your laptop with software is enough to start. Learn beatmatching and phrasing before spending on more gear."),
    ]
    rows = []
    for i, (q, answer) in enumerate(pairs):
        rows.append(example(q, answer, "role_honesty", f"curated_{i}", f"role_case_{i}"))
    return rows


# ---------- hard test set (paraphrased, never in train) ----------
def hard_test(rng: random.Random) -> list[dict]:
    rows = []
    for _ in range(30):
        root, mode, chord = rng.choice(ROOTS), rng.choice(("major", "minor")), rng.choice(ROOTS)
        quality = rng.choice(("major", "minor"))
        symbol = chord if quality == "major" else chord + "m"
        rows.append(example(f"Does a {chord} {quality} chord fit when the song is in {root} {mode}?",
                            chord_answer(symbol, root, mode), "chord_check", f"{root}_{mode}__{symbol}",
                            "hard_chord_quality"))
    for _ in range(20):
        a = rng.randrange(101, 149, 1)
        b = a + rng.choice((-7, -5, -3, 3, 5, 7))
        rows.append(example(f"Pitch fader question: {a} BPM to {b} BPM, how much is that?", tempo_answer(a, b),
                            "tempo", f"{a}_to_{b}", "hard_tempo_pitch_fader"))
    for code in CODES:
        rows.append(example(f"I'm on {code}, what are my safe next keys?", camelot_answer(code), "camelot", code,
                            "hard_camelot_next_keys"))
    for genre, (low, high) in GENRES.items():
        minutes = 45
        rows.append(example(f"I have {minutes} minutes for {genre}. Give me a phased plan from {low} to {high} BPM.",
                            f"Structure {minutes} minutes as warm-up, build, peak, and cooldown, staying within {low}–{high} BPM. "
                            "Use crate tracks whose keys you have verified; these phases are a flexible starting point, not a fixed rule.",
                            "set_plan", f"{genre}_{minutes}", "hard_set_plan_phases"))
    for prompt, answer, concept in (
        ("What key is 'Silver Orchard' by Nia Voss?", "I cannot verify that recording's key from its title and artist alone. Analyze the audio or check a reliable catalog, then I can help with harmonic mixing.", "silver_orchard"),
        ("Give me three tracks that definitely blend with 'Neon Harbor' by Kaito Verr.", "I cannot verify that track or its metadata, so I cannot promise compatible tracks. Share your crate's BPM and keys and I can help order the tracks.", "neon_harbor"),
    ):
        rows.append(example(prompt, answer, "unknown_track", concept, "hard_unverified_catalog"))
    return rows


def write(out: Path, fname: str, rows: list[dict]) -> None:
    out.mkdir(parents=True, exist_ok=True)
    with (out / fname).open("w", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")


def normalized_prompt(row: dict) -> str:
    return re.sub(r"\s+", " ", row["messages"][1]["content"]).strip().casefold()


def deduplicate(rows: list[dict]) -> tuple[list[dict], int]:
    unique: dict[str, dict] = {}
    removed = 0
    for row in rows:
        prompt = normalized_prompt(row)
        old = unique.get(prompt)
        if old is not None:
            if old["messages"][2]["content"].strip() != row["messages"][2]["content"].strip():
                raise ValueError(f"Conflicting answers for duplicate prompt: {row['messages'][1]['content']}")
            removed += 1
            continue
        unique[prompt] = row
    return list(unique.values()), removed


def assign_splits(rows: list[dict], seed: int) -> tuple[dict[str, list[dict]], dict]:
    """Stratify by task category and keep every musical concept in one partition."""
    by_category: dict[str, list[dict]] = defaultdict(list)
    for row in rows:
        by_category[row["category"]].append(row)
    splits = {name: [] for name in ("train", "valid", "test")}
    rules = {}
    for category, category_rows in sorted(by_category.items()):
        templates = sorted({row["template_id"] for row in category_rows})
        groups = {concept: [r for r in category_rows if r["concept_id"] == concept]
                  for concept in sorted({r["concept_id"] for r in category_rows})}
        grouping = "musical_concept_within_task_category"
        names = list(groups)
        random.Random(f"{seed}:{category}").shuffle(names)
        if len(names) >= 3:
            n_test = max(1, round(len(names) * 0.1))
            n_valid = max(1, round(len(names) * 0.1))
            while n_test + n_valid >= len(names):
                if n_test >= n_valid:
                    n_test -= 1
                else:
                    n_valid -= 1
        elif len(names) == 2:
            n_test, n_valid = 0, 1
        else:
            n_test, n_valid = 0, 0
        valid_names = set(names[:n_valid])
        test_names = set(names[n_valid:n_valid + n_test])
        for name in names:
            dest = "valid" if name in valid_names else "test" if name in test_names else "train"
            splits[dest].extend(groups[name])
        rules[category] = {
            "grouped_by": grouping,
            "concept_groups": len(names),
            "template_ids": templates,
        }
    for partition in splits.values():
        partition.sort(key=normalized_prompt)
    return splits, rules


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, default=OUT,
                        help="candidate output directory; defaults to training/data_candidate")
    parser.add_argument("--seed", type=int, default=7)
    args = parser.parse_args()
    rng = random.Random(args.seed)
    rows = (
        camelot_examples() + scale_examples() + chord_check_examples() + tempo_examples(rng)
        + unknown_track_examples(rng) + studio_context_examples(rng) + set_plan_examples(rng)
        + transpose_examples(rng) + role_and_honesty_examples()
    )
    rows, duplicate_count = deduplicate(rows)
    partitions, split_rules = assign_splits(rows, args.seed)
    hard = hard_test(random.Random(args.seed + 92))
    hard, hard_duplicates = deduplicate(hard)
    training_prompts = {normalized_prompt(row) for part in partitions.values() for row in part}
    hard_prompts = {normalized_prompt(row) for row in hard}
    if training_prompts & hard_prompts:
        raise ValueError("test_hard contains exact prompts present in train/valid/test")
    for name, partition in partitions.items():
        write(args.out, f"{name}.jsonl", partition)
    write(args.out, "test_hard.jsonl", hard)
    split_names = ("train", "valid", "test")
    prompts = {name: {normalized_prompt(row) for row in partitions[name]} for name in split_names}
    prompt_overlaps = {f"{a}_{b}": len(prompts[a] & prompts[b]) for a, b in
                       (("train", "valid"), ("train", "test"), ("valid", "test"))}
    template_overlaps = {f"{a}_{b}": len({(r["category"], r["template_id"]) for r in partitions[a]}
                                             & {(r["category"], r["template_id"]) for r in partitions[b]})
                         for a, b in (("train", "valid"), ("train", "test"), ("valid", "test"))}
    concept_overlaps = {f"{a}_{b}": len({(r["category"], r["concept_id"]) for r in partitions[a]}
                                            & {(r["category"], r["concept_id"]) for r in partitions[b]})
                        for a, b in (("train", "valid"), ("train", "test"), ("valid", "test"))}
    manifest = {
        "dataset_version": "candidate-1",
        "seed": args.seed,
        "output_path": str(args.out),
        "source": "synthetic examples from training/build_dataset.py; do not treat as human-reviewed",
        "counts": {name: len(partitions[name]) for name in split_names} | {"test_hard": len(hard)},
        "deduplicated_prompt_rows_removed": duplicate_count,
        "test_hard_duplicate_rows_removed": hard_duplicates,
        "exact_prompt_overlap_counts": prompt_overlaps,
        "template_family_overlap_counts": template_overlaps,
        "concept_overlap_counts": concept_overlaps,
        "split_rules_by_category": split_rules,
        "category_counts": {name: dict(sorted(Counter(r["category"] for r in part).items()))
                            for name, part in partitions.items()},
        "limitations": [
            "Splits are stratified by task category and grouped by musical concept so the same chord, key, tempo pair, track, or set-plan input cannot appear in multiple splits.",
            "Prompt template styles may recur across splits; the separate, hand-authored challenge suite is intended to probe wording and workflows outside these synthetic templates.",
            "The challenge suite is authored but pending human and music-domain review.",
        ],
    }
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"train={len(partitions['train'])} valid={len(partitions['valid'])} "
          f"test={len(partitions['test'])} test_hard={len(hard)} duplicates_removed={duplicate_count} -> {args.out}")


if __name__ == "__main__":
    main()
