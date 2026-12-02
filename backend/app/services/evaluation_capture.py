"""Private, opt-in traces for explicitly named synthetic evaluation requests."""
import json
import logging
import os
from pathlib import Path
import re
import math
import stat


def capture_provider_prompt(settings, session, messages):
    """Opt-in synthetic-only copy of the actual outbound provider wire.

    No prompt reconstruction, runtime logging, tokenizer/model loading or public
    response fields. Missing captures make an evaluation incomplete, never a
    reason to interrupt an ordinary application request.
    """
    meta = getattr(session, "_evaluation_capture", {})
    session_id, request_id = meta.get("session_id", ""), meta.get("request_id", "")
    if (settings.env != "evaluation" or not settings.evaluation_capture_dir
            or not session_id.startswith(("live-eval-", "grounding-eval-"))
            or not re.fullmatch(r"[a-f0-9]{32}", request_id)):
        return
    attempt, revision = meta.get("attempt", 0), meta.get("revision", 0)
    if type(attempt) is not int or attempt not in (0, 1) or type(revision) is not int or not 0 <= revision <= 16:
        return
    try:
        directory = Path(settings.evaluation_capture_dir)
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        info = directory.lstat()
        if directory.is_symlink() or not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise OSError("Private evaluation directory required")
        directory = directory / "provider-prompts"
        directory.mkdir(mode=0o700, exist_ok=True)
        info = directory.lstat()
        if directory.is_symlink() or not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise OSError("Private provider-prompt directory required")
        record = {"schema": "roro.actual-provider-prompt.v1", "stage": "provider-prompt", **meta, "messages": messages,
            "components": {"contract": session.response_contract_block, "knowledge": session.kb_block,
                           "web": session.web_block, "plan": session.plan_block},
            "selected_knowledge": session.kb_sources,
            "tool_evidence": [item.model_dump(mode="json") for item in session.tool_evidence],
            "audio_evidence": [item.model_dump(mode="json") for item in session.audio_evidence],
            "token_count": None, "token_count_status": "offline exact tokenizer or provider usage required"}
        target = directory / f"{request_id}-attempt-{attempt}-revision-{revision}-provider-prompt.json"
        with os.fdopen(os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600), "w") as stream:
            json.dump(record, stream, indent=2, ensure_ascii=False)
            stream.write("\n")
    except FileExistsError:
        return
    except (OSError, TypeError, ValueError):
        logging.getLogger(__name__).warning("evaluation.prompt_capture_unavailable", extra={"request_id": request_id})


def capture_candidate(settings, session_id, request_id, attempt, candidate, evidence, violations, timings, *,
                      stage="validated", pass_ordinal=None, provider_metrics=None, revision=0):
    if (settings.env != "evaluation" or not settings.evaluation_capture_dir
            or not session_id.startswith(("grounding-eval-", "live-eval-"))
            or not re.fullmatch(r"[a-f0-9]{32}", request_id)):
        return
    if type(attempt) is not int or attempt not in {0, 1}:
        return
    if type(revision) is not int or not 0 <= revision <= 16:
        return
    if stage not in {"validated", "initial-output-truncated", "correction-output-truncated", "continuation-terminal"}:
        return
    if stage != "validated" and (type(pass_ordinal) is not int or not 1 <= pass_ordinal <= 4):
        return
    try:
        directory = Path(settings.evaluation_capture_dir)
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        info = directory.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise OSError("Private evaluation directory required")
        suffix = "" if stage == "validated" else f"-pass-{pass_ordinal}-{stage}"
        # Revisions share their HTTP correlation ID. Keep legacy revision-zero
        # names, but never let an obsolete observation hide the revised one.
        revision_suffix = f"-revision-{revision}" if revision else ""
        target = directory / f"{request_id}-attempt-{attempt}{revision_suffix}{suffix}.json"
        record = {"request_id": request_id, "session_id": session_id, "attempt": attempt,
                  "revision": revision,
                  "candidate": candidate[:16000], "capture_truncated": len(candidate) > 16000,
                  "tool_evidence": [item.model_dump(mode="json") for item in evidence],
                  "violations": [{"rule": item.rule, "expected": item.expected, "actual": item.actual} for item in violations],
                  "timings": dict(timings), "stage": stage,
                  "pass_ordinal": pass_ordinal, "provider_metrics": {key: value for key, value in (provider_metrics or {}).items()
                      if isinstance(key, str) and re.fullmatch(r"[a-z0-9_]{1,96}", key)
                      and type(value) in {int, float} and math.isfinite(value)}}
        with os.fdopen(os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as stream:
            json.dump(record, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
    except FileExistsError:
        return  # Preserve the first observation; never overwrite or follow a link.
    except OSError:
        logging.getLogger(__name__).warning("evaluation.capture_unavailable", extra={"request_id": request_id})
