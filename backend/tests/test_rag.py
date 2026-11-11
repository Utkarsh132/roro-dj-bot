from app.services.rag import load_chunks, top_by_keywords
from app.services.web import needs_web

CHUNKS = load_chunks()


def titles(q):
    return " | ".join(c.title + c.text for c in top_by_keywords(q, CHUNKS))


def test_loads_all_sections():
    assert len(CHUNKS) >= 60


def test_house_pioneer():
    assert "Knuckles" in titles("Who pioneered Chicago house music?")


def test_a_minor_chords():
    assert "Dm, Em" in titles("What are the diatonic chords in A minor?")


def test_amapiano_log_drum():
    assert "log drum" in titles("What instrument defines amapiano?")


def test_web_routing():
    assert needs_web("Who is the current prime minister of Canada?")
    assert needs_web("What are the latest Ableton features?")
    assert not needs_web("What is a minor third?")
    assert not needs_web("How many semitones are in an octave?")
