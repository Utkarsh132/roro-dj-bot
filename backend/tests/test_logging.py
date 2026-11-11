import json
import logging
import sys

from app.services.logging_config import JsonFormatter


def test_private_provider_log_retains_exception_cause():
    try:
        raise RuntimeError("provider connection closed")
    except RuntimeError:
        record = logging.LogRecord("app.test", logging.ERROR, __file__, 1,
                                   "chat.provider_failed", (), sys.exc_info())
    record.request_id = "test-request"
    payload = json.loads(JsonFormatter().format(record))
    assert payload["request_id"] == "test-request"
    assert "RuntimeError: provider connection closed" in payload["exception"]
