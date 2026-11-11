class RoroDJError(Exception):
    """Base application failure."""

class ProviderError(RoroDJError):
    pass

class ProviderTerminatedError(ProviderError):
    """Matching native acknowledgement proves idle, but not a complete answer.

    Only a provider with verified terminal ownership may raise this. Unlike an
    unknown transport failure it permits releasing capacity, while acceptance
    must still fail and discard any provisional text.
    """

class KnowledgeError(RoroDJError):
    pass

class WebSearchError(RoroDJError):
    pass

class SessionPersistenceError(RoroDJError):
    pass

class SessionConflictError(RoroDJError):
    """Session changed while a reply was being generated."""


class AuthenticationError(RoroDJError):
    """Credentials expired, were revoked or no longer identify an active user."""


class AuthenticationVerificationUnavailableError(RoroDJError):
    """The session authority could not be reached or returned unusable proof.

    Private operations fail closed, but this is not evidence of logout.
    """


class CopilotAccessError(RoroDJError):
    """The website session remains valid, but Copilot access is unavailable."""
    def __init__(self, code):
        messages = {
            "copilot_disabled": (503, "DJ Copilot is temporarily disabled. Your account and draft are retained."),
            "beta_not_approved": (403, "Your website account is signed in, but DJ Copilot beta access is not approved."),
            "website_login_required": (409, "Use your existing website account to access this Copilot beta."),
        }
        self.status_code, message = messages[code]
        self.code = code
        super().__init__(message)


class SessionNotFoundError(RoroDJError):
    """Uniform error for absent, foreign and unowned conversations."""


class AudioAnalysisNotFoundError(RoroDJError):
    """Uniform error for absent and foreign analysis references."""


class AudioAnalysisUnavailableError(RoroDJError):
    """Owned analysis expired or was deliberately revoked."""


class ResponseConstraintError(RoroDJError):
    """Completed generation could not satisfy a supported response rule."""
    def __init__(self, rule_ids, retry_count=0, request_id=None):
        self.rule_ids = list(dict.fromkeys(rule_ids))
        labels = {"words_per_title": "words per title", "title_count": "title count", "lyric_lines": "lyric line count",
                  "words_per_lyric_line": "words in the specified lyric line",
                  "words": "answer word limit", "list_items": "bullet or step count", "items": "item count",
                  "excluded": "excluded words", "output_only": "requested output only", "question_only": "one question only",
                  "questions": "question count", "lyric_permission": "lyric drafting permission",
                  "unchanged_transformation": "requested text change", "incomplete_output": "a complete answer",
                  "production_detector_audibility": "a source-backed compressor explanation"}
        reason = ", ".join(labels.get(rule, "response requirements") for rule in self.rule_ids[:3])
        super().__init__(f"The answer could not meet {reason or 'the response requirements'}; no turn was saved.")
        self.retry_count = retry_count
        self.request_id = request_id

    def public_details(self):
        details = {"code": "response_constraint_failed", "rule_ids": self.rule_ids,
                   "retry_count": self.retry_count, "request_id": self.request_id}
        if "incomplete_output" in self.rule_ids:
            # No rejected text or prompt crosses this boundary. The browser
            # already owns the original request/ordered instruction ledger.
            # Recovery requires a new explicit user action and a new budgeted
            # logical turn; this is not automatic continuation or acceptance.
            details["recovery"] = {"kind": "compact_retry", "requires_user_action": True,
                                   "saved": False, "preserves_requirements": True}
        return details
class RequestVerificationError(Exception):
    """Cookie authentication supplied invalid CSRF verification."""
