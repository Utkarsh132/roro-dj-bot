"""Reference facts the model must use instead of guessing."""

GENRE_FACTS: dict[str, str] = {
    "ambient / downtempo": "60-110 BPM, beatless or soft pulse, pads, slow evolution",
    "lo-fi hip hop": "70-90 BPM, dusty drums, jazzy chords, relaxed",
    "hip hop": "80-100 BPM, boom-bap or trap drums, sample or 808 bass",
    "reggaeton": "90-100 BPM, dembow rhythm",
    "afrobeats": "95-110 BPM, syncopated percussion, warm bass",
    "amapiano": "108-115 BPM (about 112 typical), log drum bass, jazzy piano chords, shakers",
    "disco / nu-disco": "110-125 BPM, four-on-the-floor, funky bass, strings",
    "deep house": "118-124 BPM, warm chords, soft kick, groove-focused",
    "afro house": "118-124 BPM, organic percussion, chants, hypnotic",
    "melodic techno": "120-126 BPM (Afterlife style often 120-124), minor keys, arpeggios, emotional builds and breakdowns",
    "progressive house": "120-128 BPM, long layered builds, melodic",
    "house": "120-128 BPM, four-on-the-floor, vocals, grooves",
    "minimal / tech house": "122-128 BPM, rolling bass, percussive, DJ-friendly",
    "techno": "125-135 BPM, driving kick, hypnotic, dark or industrial textures",
    "electro": "125-135 BPM, robotic drums, syncopated",
    "uk garage": "130-135 BPM, shuffled 2-step drums",
    "trance": "130-140 BPM (about 138 typical), supersaws, long breakdowns",
    "dubstep": "138-142 BPM, half-time feel, heavy sub bass",
    "hard techno": "145-160 BPM, distorted kicks, relentless",
    "drum and bass": "170-176 BPM, fast breakbeats, deep sub bass",
}


def genre_cheat_sheet() -> str:
    return "\n".join(f"- {name}: {facts}" for name, facts in GENRE_FACTS.items())


CAMELOT: dict[str, str] = {
    "1A": "Ab minor", "1B": "B major", "2A": "Eb minor", "2B": "F# major",
    "3A": "Bb minor", "3B": "Db major", "4A": "F minor", "4B": "Ab major",
    "5A": "C minor", "5B": "Eb major", "6A": "G minor", "6B": "Bb major",
    "7A": "D minor", "7B": "F major", "8A": "A minor", "8B": "C major",
    "9A": "E minor", "9B": "G major", "10A": "B minor", "10B": "D major",
    "11A": "F# minor", "11B": "A major", "12A": "Db minor", "12B": "E major",
}


def camelot_sheet() -> str:
    return ", ".join(f"{code}={key}" for code, key in CAMELOT.items())
