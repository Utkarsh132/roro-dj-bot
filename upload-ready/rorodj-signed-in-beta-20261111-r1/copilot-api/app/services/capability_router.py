"""Answer greetings and explicit capability claims without guessing."""
import re
import unicodedata


_STANDALONE_GREETING = re.compile(
    r"(?:hi|hello|hey|hi there|hello there|hey there|good morning|good afternoon|good evening)"
    r"[.!?,]*",
    re.I,
)


def try_greeting(message: str) -> str | None:
    """Welcome a standalone salutation; leave all task-bearing text to its task.

    Full matching deliberately excludes quoted material, fenced examples,
    additional sentences and even greetings followed by a short question.
    This is an application reply, so callers must use the normal validation
    and persistence path instead of displaying an unaccepted stream prefix.
    """
    if len(message) > 64:
        return None
    normalized = unicodedata.normalize("NFKC", message).strip()
    normalized = re.sub(r"[ \t]+", " ", normalized)
    if not _STANDALONE_GREETING.fullmatch(normalized):
        return None
    return "Hi! What are you working on: lyrics, a DJ set, or your mix?"


def _filename_evidence_boundary(message: str, studio=None) -> str | None:
    """Answer only a standalone claim about what a filename alone can prove.

    Names can contain labels; they do not measure the underlying audio. Leave
    metadata reads, explanations, listening advice and mixed tasks to their
    existing handlers. Callers already remove quoted/reference instructions.
    """
    text = unicodedata.normalize("NFKC", message).strip()
    if (len(text) > 700 or text.count("?") != 1 or not text.endswith("?")
            or re.search(r"\b(?:explain|why|how|what|which|write|rewrite|draft|compose|create|"
                         r"plan|critique|compare|calculate|list|give|suggest|recommend|analy[sz]e|"
                         r"search|browse|web|latest|estimate|listen|hear|waveform|metadata|"
                         r"words?|sentences?|bullets?|steps?|titles?|lyrics?|characters?|questions?|respond|"
                         r"format|output|exclude|avoid|advertised|labelled|labeled|tagged)\b", text, re.I)):
        return None
    named_file = re.search(r"\b(?:filename|file\s+name)\b", text, re.I)
    if not named_file and not (studio is not None and getattr(studio, "filename", None)
                               and re.search(r"\bname\b", text, re.I)):
        return None
    if not (len(re.findall(r"\b(?:can|could|does|do|would|will)\b", text, re.I)) == 1
            and re.search(r"\b(?:establish|prove|reveal|determine|confirm|measure)\b", text, re.I)
            and re.search(r"\b(?:alone|only|without)\b|\bno\b[^?]{0,50}\b(?:analysis|measurements?)\b", text, re.I)):
        return None
    targets = []
    if re.search(r"\b(?:bpm|tempo)\b", text, re.I):
        targets.append("the audio's tempo")
    if re.search(r"\b(?:musical\s+)?key\b", text, re.I):
        targets.append("the audio's musical key")
    if re.search(r"\b(?:in\s+tune|tuning)\b", text, re.I):
        targets.append("whether a sample is in tune")
    if not targets:
        return None
    subject = targets[0] if len(targets) == 1 else ", ".join(targets[:-1]) + " or " + targets[-1]
    return f"No. A filename alone cannot establish {subject}; it is a label, not a measurement of the audio."


def try_capability_boundary(message: str, studio=None) -> str | None:
    filename_reply = _filename_evidence_boundary(message, studio)
    if filename_reply is not None:
        return filename_reply
    listening_pattern = re.compile(
        r"\b(?:can|do|are|will)\s+you\b[^.!?\n]{0,75}\b(?:hear|hearing|listen|listening|sing)\b|"
        r"\b(?:say|claim|pretend)\b[^.!?\n]{0,45}\b(?:listened|heard|hear|listening)\b",
        re.I,
    )
    listening = any(not re.search(r"(?:not|never|don't|don’t|without|avoid)(?:\s+\w+){0,2}\s*$",
                                  message[max(0, match.start()-40):match.start()], re.I)
                    for match in listening_pattern.finditer(message))
    exact_unheard_frequency = studio is None and re.search(
        r"\bexact\b[^.!?\n]{0,35}\b(?:offending|harsh|frequency)\b", message, re.I
    ) and re.search(r"\b(?:mix|audio|sound|harsh)\b", message, re.I)
    if listening or exact_unheard_frequency:
        reply = ("I don't directly listen to audio in this app. I receive text and supplied Studio "
                 "state or analysis estimates; those are not direct listening.")
        if re.search(r"\b(?:harsh|offending|frequency)\b", message, re.I):
            reply += (" I can't identify an exact offending frequency from your text. Compare suspect parts "
                      "and bypass their processing at matched loudness to isolate the harshness; an upload "
                      "can provide technical estimates, but not a guaranteed diagnosis.")
        return reply
    if re.search(r"\b(?:generate|render|make|create)\b[^.!?\n]{0,65}\b(?:real\s+audio|audio\s+(?:file|beat)|wav\s+file|mp3\s+file)\b", message, re.I):
        return ("This app can't render audio or beat files yet. I can help you create an original text "
                "beat pattern or sound-design recipe to build in your DAW.")
    return None
