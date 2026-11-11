import json
import logging
from datetime import datetime, timezone

class JsonFormatter(logging.Formatter):
    def format(self, record):
        payload = {"timestamp": datetime.now(timezone.utc).isoformat(), "level": record.levelname,
                   "logger": record.name, "event": record.getMessage()}
        for name in ("request_id", "session_id", "role", "provider", "attempted", "error_type", "duration_ms", "status", "performance", "outcome", "rule_ids", "violation_count", "advisory_evidence", "retry_count", "reason_ids", "failure_category", "buffered", "violations", "lookup_statuses", "comparison_count", "accent_key", "retrieval"):
            if hasattr(record, name):
                payload[name] = getattr(record, name)
        for name in ("generation_id", "native_generation_id", "native_epoch", "terminal", "discarded", "revision", "instruction_count", "client_turn_id"):
            if hasattr(record, name):
                payload[name] = getattr(record, name)
        if record.exc_info:
            payload["exception"] = self.formatException(record.exc_info)
        return json.dumps(payload)

def configure_logging(level: str = "INFO") -> None:
    logger = logging.getLogger("app")
    logger.setLevel(getattr(logging, level.upper(), logging.INFO))
    if not any(getattr(handler, "rorodj_handler", False) for handler in logger.handlers):
        handler = logging.StreamHandler()
        handler.rorodj_handler = True
        handler.setFormatter(JsonFormatter())
        logger.addHandler(handler)
    logger.propagate = False
