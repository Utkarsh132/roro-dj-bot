"""20 genre/history/theory questions with known answers. Run with the backend + Ollama running."""
import importlib.util
import re
import sys
import uuid
from pathlib import Path

QUESTIONS = [
    ("Who is called the godfather of house music?", [r"knuckles"]),
    ("Which city is the birthplace of techno?", [r"detroit"]),
    ("Name the Belleville Three.", [r"atkins", r"may", r"saunderson"]),
    ("What is the typical BPM range of drum and bass?", [r"17\d|160"]),
    ("Where did amapiano originate?", [r"south africa"]),
    ("Which sound is the signature of amapiano?", [r"log drum"]),
    ("Which DJ is credited with starting hip hop in 1973?", [r"herc"]),
    ("In what year was the MIDI standard introduced?", [r"1983"]),
    ("Which Roland drum machine was released in 1980?", [r"808"]),
    ("Who composed the Brandenburg Concertos?", [r"bach"]),
    ("In what year did commercial CDs first go on sale?", [r"1982"]),
    ("What year was Mozart born?", [r"1756"]),
    ("What is the relative minor of C major?", [r"a minor"]),
    ("What are the diatonic chords of A minor?", [r"\bdm\b", r"\bem\b", r"\bg\b"]),
    ("Which Camelot code is A minor?", [r"8a"]),
    ("Which is faster, Allegro or Adagio?", [r"allegro"]),
    ("How many semitones are in an octave?", [r"\b12\b|twelve"]),
    ("Which country did reggae come from?", [r"jamaica"]),
    ("Which German band released the album Autobahn in 1974?", [r"kraftwerk"]),
    ("Who recorded the jazz album Kind of Blue?", [r"miles davis"]),
]

spec = importlib.util.spec_from_file_location("eval_chat", Path(__file__).with_name("eval_chat.py"))
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


def main() -> None:
    passed = 0
    for question, patterns in QUESTIONS:
        session = f"kb-{uuid.uuid4().hex[:8]}"
        try:
            reply, secs = mod.chat(session, "general", question)
        except Exception as exc:
            print(f"[FAIL  ] {question} -> {exc}")
            continue
        missing = [p for p in patterns if not re.search(p, reply, re.I)]
        ok = not missing
        passed += ok
        print(f"[{'PASS' if ok else 'REVIEW':6}] {secs:4.1f}s {question}" + (f"  -> missing {missing}" if missing else ""))
        if missing:
            print("          reply:", reply.replace("\n", " ")[:220])
    print(f"\n{passed}/{len(QUESTIONS)} passed")
    sys.exit(0 if passed == len(QUESTIONS) else 1)


if __name__ == "__main__":
    main()
