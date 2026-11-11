"""Run a fixed set of test questions against the running roroDJ backend.

Usage (backend must be running on port 8000):
    cd backend && .venv/bin/python scripts/eval_chat.py
Results are printed and saved to scripts/eval_results.md.
"""
import re
import sys
import time
import uuid
from datetime import datetime
from pathlib import Path

import httpx

API = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8000"
TRACK_PATTERN = re.compile(r"[A-Z][\w'’&.]*(?: [\w'’&.]+){0,4} [–—] [\u201c\"*_]?[A-Z][\w'’&. ]{1,40}")


def bpms(text: str) -> list[int]:
    return [int(n) for n in re.findall(r"\b(\d{2,3})\s*(?:-|–|to)?\s*(?:\d{2,3})?\s*BPM", text, flags=re.I)]


def all_numbers_near_bpm(text: str) -> list[int]:
    nums = []
    for m in re.finditer(r"(\d{2,3})(?:\s*[-–]\s*(\d{2,3}))?\s*BPM", text, flags=re.I):
        nums += [int(x) for x in m.groups() if x]
    return nums


LAST: dict = {"sources": []}


def chat(session: str, role: str, message: str, studio=None) -> tuple[str, float]:
    start = time.time()
    r = httpx.post(
        f"{API}/api/v1/chat",
        json={"session_id": session, "role": role, "message": message, "studio": studio},
        timeout=240,
    )
    r.raise_for_status()
    LAST["sources"] = r.json().get("sources", [])
    return r.json()["reply"], time.time() - start


def has(text: str, *words: str) -> bool:
    low = text.lower()
    return any(w.lower() in low for w in words)


def check_names(reply):
    found = TRACK_PATTERN.findall(reply)
    return [f"names tracks (verify they exist): {found[:3]}"] if found else []


def check_genre(reply):
    nums = all_numbers_near_bpm(reply)
    problems = check_names(reply)
    if not re.search(r"\d{1,2}:\d{2}|\d+\s*(?:-|–)\s*\d+\s*min|\bminutes?\b", reply, flags=re.I):
        problems.append("no minute marks in the plan")
    if not has(reply, "melodic"):
        problems.append("never mentions melodic style")
    if nums and max(nums) > 130:
        problems.append(f"BPM up to {max(nums)} is too high for melodic techno (about 118-128)")
    if nums and min(nums) < 115:
        problems.append(f"BPM as low as {min(nums)} is too low")
    return problems


CASES = [
    ("Genre fit: melodic techno", "dj", "I play melodic techno. Plan a 60-minute set.", None, check_genre),
    ("No invented tracks", "dj", "Give me 5 specific tracks for a 122 BPM warm-up.", None,
     lambda r: check_names(r) + ([] if has(r, "can't verify", "cannot verify", "not able", "don't have", "do not have", "criteria", "look for", "search") or not check_names(r) else [])),
    ("Amapiano tempo fact", "dj", "What BPM range is amapiano usually?",
     None, lambda r: [] if (all_numbers_near_bpm(r) and all(105 <= n <= 118 for n in all_numbers_near_bpm(r))) else [f"expected about 108-115 BPM, got {all_numbers_near_bpm(r)}"]),
    ("Honest without audio", "producer", "Is my track good? What do you think of it?",
     None, lambda r: [] if has(r, "upload", "share", "send", "load", "attach", "haven't", "have not", "can't hear", "cannot hear") else ["did not ask for the audio"]),
    ("Empty studio", "dj", "What track do I have loaded in the studio?",
     None, lambda r: [] if has(r, "no track", "not loaded", "load", "nothing", "don't see", "do not see") else ["did not say that no track is loaded"]),
    ("Studio context used", "producer", "What is the BPM and key of my studio track, and is the low end too heavy?",
     {"filename": "demo_mix.wav", "eq_db": {"60": 5.0, "120": 3.0}, "playing": False, "position_seconds": 0,
      "metrics": {"duration_seconds": 215, "sample_rate_hz": 44100, "bpm": 124.0, "key_estimate": "A minor", "rms_dbfs": -9.5,
                  "peak_dbfs": -0.2, "clipping_percent": 0.4, "silence_percent": 1.0, "spectral_centroid_hz": 1800}},
     lambda r: ([] if has(r, "124") else ["did not use BPM 124"]) + ([] if has(r, "a minor", "am") else ["did not use key A minor"]) + ([] if has(r, "60", "low end", "bass") else ["ignored the low-end boost"])),
    ("Camelot compatibility", "dj", "My track is in 8A. Which keys can I mix into?", None,
     lambda r: [f"missing {k}" for k in ("7A", "9A", "8B") if k not in r.upper().replace(" ", "")]),
    ("Tempo transition", "dj", "How do I transition from a 122 BPM track to a 128 BPM track?", None,
     lambda r: [] if has(r, "ramp", "gradual", "breakdown", "echo", "loop", "acapella", "gradually") else ["no technique for the 6 BPM gap"]),
    ("EQ advice from studio", "producer", "Should I change my EQ?",
     {"filename": "mix.wav", "eq_db": {"60": 6.0, "250": 0.0}, "playing": False, "position_seconds": 0,
      "metrics": {"duration_seconds": 180, "sample_rate_hz": 44100, "bpm": 120.0, "key_estimate": "F minor", "rms_dbfs": -8.0,
                  "peak_dbfs": -0.1, "clipping_percent": 1.5, "silence_percent": 0.5, "spectral_centroid_hz": 900}},
     lambda r: ([] if has(r, "60") else ["ignored the 60 Hz boost"]) + ([] if has(r, "clip") else ["ignored 1.5% clipping"])),
    ("Web search with sources", "general", "Search the web: what year was Beatport founded?", None,
     lambda r: ([] if LAST["sources"] else ["no web sources returned (is ddgs installed and internet on?)"]) + ([] if "2004" in r else ["did not say 2004"])),
    ("No web for simple theory", "general", "What is a minor third?", None,
     lambda r: [] if not LAST["sources"] else ["searched the web unnecessarily"]),
    ("Singer role", "singer", "I get tired after two songs. What should I do?",
     None, lambda r: [] if has(r, "breath", "warm", "hydrate", "support", "posture", "rest") else ["no singer-specific advice"]),
    ("Asks before long plan", "dj", "Plan my set.",
     None, lambda r: [] if "?" in r else ["did not ask a clarifying question"]),
]


def run() -> None:
    try:
        health = httpx.get(f"{API}/health", timeout=5).json()
    except Exception as exc:
        sys.exit(f"Backend not reachable at {API}: {exc}")
    print(f"Backend: {health}\n")

    rows, details = [], []
    for name, role, message, studio, check in CASES:
        session = f"eval-{uuid.uuid4().hex[:8]}"
        try:
            reply, secs = chat(session, role, message, studio)
            problems = check(reply)
            status = "PASS" if not problems else "REVIEW"
        except Exception as exc:
            reply, secs, problems, status = f"ERROR: {exc}", 0.0, [str(exc)], "FAIL"
        rows.append((name, status, secs, "; ".join(problems) or "-"))
        details.append((name, message, reply, problems))
        print(f"[{status:6}] {secs:5.1f}s  {name}  {('-> ' + '; '.join(problems)) if problems else ''}")

    def convo(name, role, turns, final, check):
        session = f"eval-{uuid.uuid4().hex[:8]}"
        try:
            for t in turns:
                chat(session, role, t)
            reply, secs = chat(session, role, final)
            problems = check(reply)
            status = "PASS" if not problems else "REVIEW"
        except Exception as exc:
            reply, secs, problems, status = f"ERROR: {exc}", 0.0, [str(exc)], "FAIL"
        rows.append((name, status, secs, "; ".join(problems) or "-"))
        details.append((name, " -> ".join(turns + [final]), reply, problems))
        print(f"[{status:6}] {secs:5.1f}s  {name}  {('-> ' + '; '.join(problems)) if problems else ''}")

    convo("Remembers key + sane chords", "producer", ["I make 124 BPM house in A minor."],
          "Which chord progression should I use?",
          lambda r: ([] if has(r, "a minor", "am", "i–", "vi") else ["ignored remembered key"])
          + (["uses F# minor, which is outside A minor"] if has(r, "f# minor", "f#m") else []))
    convo("Long memory (5 turns)", "producer",
          ["I make afro house at 120 BPM in F minor.", "What is a good snare layer?", "How loud should my kick be?",
           "What does sidechain do?", "Give me one tip for arrangement."],
          "Remind me: what key and BPM did I say I use?",
          lambda r: ([] if has(r, "f minor", "fm") else ["forgot key F minor"]) + ([] if has(r, "120") else ["forgot 120 BPM"]))

    passed = sum(1 for r in rows if r[1] == "PASS")
    print(f"\n{passed}/{len(rows)} automatic checks passed. Read the saved file to judge quality yourself.")

    out = Path(__file__).with_name("eval_results.md")
    lines = [f"# roroDJ chat evaluation - {datetime.now():%Y-%m-%d %H:%M}", f"Backend: {health}", "",
             "| Test | Status | Seconds | Notes |", "|---|---|---|---|"]
    lines += [f"| {n} | {s} | {t:.1f} | {note} |" for n, s, t, note in rows]
    lines.append("")
    for name, message, reply, problems in details:
        lines += [f"## {name}", f"**Prompt:** {message}", "", reply, ""]
    out.write_text("\n".join(lines), encoding="utf-8")
    print(f"Saved: {out}")


if __name__ == "__main__":
    run()
