"""Revision-scoped private evidence, using isolated files and controlled providers."""
import json
import logging
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.main import app, get_orchestrator
from app.services.evaluation_capture import capture_candidate
from test_bounded_completion_flow import setup_flow, submit, accounting, TITLE


REQUEST_ID = "a" * 32
SESSION_ID = "live-eval-revision-capture"


def settings(directory, *, env="evaluation"):
    return SimpleNamespace(env=env, evaluation_capture_dir=str(directory))


@pytest.mark.parametrize("stage,ordinal", [
    ("validated", None), ("initial-output-truncated", 1),
    ("correction-output-truncated", 2), ("continuation-terminal", 2),
])
def test_revisions_do_not_hide_each_other_or_overwrite_first_observation(tmp_path, stage, ordinal):
    directory = tmp_path / "private"
    config = settings(directory)
    options = dict(stage=stage, pass_ordinal=ordinal)
    capture_candidate(config, SESSION_ID, REQUEST_ID, 0, "old revision", [], [], {}, **options)
    capture_candidate(config, SESSION_ID, REQUEST_ID, 0, "new revision", [], [], {}, revision=1, **options)
    capture_candidate(config, SESSION_ID, REQUEST_ID, 0, "replacement must not win", [], [], {}, revision=1, **options)
    suffix = "" if stage == "validated" else f"-pass-{ordinal}-{stage}"
    original = directory / f"{REQUEST_ID}-attempt-0{suffix}.json"
    revised = directory / f"{REQUEST_ID}-attempt-0-revision-1{suffix}.json"
    assert {p.name for p in directory.iterdir()} == {original.name, revised.name}
    assert json.loads(original.read_text())["revision"] == 0
    record = json.loads(revised.read_text())
    assert record["revision"] == 1 and record["candidate"] == "new revision"
    assert json.loads(original.read_text())["candidate"] == "old revision"


@pytest.mark.parametrize("revision", [-1, 17, True, False, 1.0, "1", None])
def test_invalid_revisions_do_not_create_a_directory(tmp_path, revision):
    directory = tmp_path / "must-not-exist"
    capture_candidate(settings(directory), SESSION_ID, REQUEST_ID, 0, "synthetic", [], [], {}, revision=revision)
    assert not directory.exists()


def test_revision_upper_bound_preserves_private_bounded_capture_and_symlink_safety(tmp_path):
    directory = tmp_path / "private"
    config = settings(directory)
    capture_candidate(config, SESSION_ID, REQUEST_ID, 1, "x" * 16001, [], [], {}, revision=16,
                      provider_metrics={"safe_ms": 1.5, "private_text": "do not copy", "flag": True,
                                        "infinite_ms": float("inf")})
    target = directory / f"{REQUEST_ID}-attempt-1-revision-16.json"
    record = json.loads(target.read_text())
    assert record["revision"] == 16 and len(record["candidate"]) == 16000
    assert record["capture_truncated"] is True and record["provider_metrics"] == {"safe_ms": 1.5}
    assert directory.stat().st_mode & 0o777 == 0o700
    assert target.stat().st_mode & 0o777 == 0o600
    outside = tmp_path / "untouched.txt"
    outside.write_text("preserve")
    linked = directory / f"{'b' * 32}-attempt-0-revision-16.json"
    linked.symlink_to(outside)
    capture_candidate(config, SESSION_ID, "b" * 32, 0, "must not replace", [], [], {}, revision=16)
    assert linked.is_symlink() and outside.read_text() == "preserve"


@pytest.mark.parametrize("overrides", [
    {"env": "development"}, {"env": "production"}, {"session_id": "ordinary-conversation"},
    {"request_id": "../bad"}, {"attempt": 2}, {"attempt": True},
    {"stage": "unknown"}, {"stage": "continuation-terminal", "pass_ordinal": True},
    {"stage": "continuation-terminal", "pass_ordinal": 5},
])
def test_revision_does_not_relax_existing_capture_gates(tmp_path, overrides):
    directory = tmp_path / "must-not-exist"
    arguments = dict(session_id=SESSION_ID, request_id=REQUEST_ID, attempt=0,
                     candidate="synthetic", evidence=[], violations=[], timings={}, revision=1)
    overrides = dict(overrides)
    env = overrides.pop("env", "evaluation")
    arguments.update(overrides)
    capture_candidate(settings(directory, env=env), **arguments)
    assert not directory.exists()


@pytest.mark.parametrize("kind", ["public", "symlink"])
def test_revision_cannot_use_nonprivate_or_symlink_directory(tmp_path, kind):
    public = tmp_path / "public"
    public.mkdir(mode=0o755)
    directory = public
    if kind == "symlink":
        directory = tmp_path / "link"
        directory.symlink_to(public, target_is_directory=True)
    capture_candidate(settings(directory), SESSION_ID, REQUEST_ID, 0, "synthetic", [], [], {}, revision=1)
    assert not list(public.iterdir())


def test_filesystem_failure_remains_best_effort_and_logs_no_candidate(tmp_path, monkeypatch):
    directory = tmp_path / "private"
    original = Path.mkdir

    def unavailable(path, *args, **kwargs):
        if path == directory:
            raise OSError("synthetic storage outage")
        return original(path, *args, **kwargs)

    monkeypatch.setattr(Path, "mkdir", unavailable)
    warning = Mock()
    monkeypatch.setattr(logging.getLogger("app.services.evaluation_capture"), "warning", warning)
    capture_candidate(settings(directory), SESSION_ID, REQUEST_ID, 0,
                      "private synthetic candidate", [], [], {}, revision=1)
    assert not directory.exists()
    warning.assert_called_once_with("evaluation.capture_unavailable", extra={"request_id": REQUEST_ID})


@pytest.mark.parametrize("stream", [False, True])
def test_runner_propagates_revision_into_all_three_capture_hooks(setup_flow, tmp_path, monkeypatch, stream):
    native, repository, controller = setup_flow([
        ("Broken Hea", "length", False), ("rt", "stop", True), ("Silver Lantern", "stop", False),
    ])
    service = app.dependency_overrides[get_orchestrator]()
    directory = tmp_path / "private-captures"
    service.settings = service.settings.model_copy(update={
        "env": "evaluation", "evaluation_capture_dir": str(directory),
    })
    # Steerable HTTP turns construct the runner from the application settings.
    # Keep that path on the same isolated controlled-provider configuration.
    import app.main as main_module
    monkeypatch.setattr(main_module, "settings", service.settings)
    payload = dict(session_id=SESSION_ID, message=TITLE, web=False, client_turn_id=str(uuid4()),
                   steerable=True, instructions=[{"id": str(uuid4()), "text": "Keep all requirements."}])
    with TestClient(app) as client:
        response, events, result = submit(client, payload, stream)
    assert response.status_code == 200, response.text
    assert result["reply"] == "Silver Lantern"
    assert result["quality"]["retry_count"] == result["quality"]["continuation_count"] == 1
    assert len(native.submitted) == 3
    files = sorted(directory.glob("*.json"))
    records = [json.loads(path.read_text()) for path in files]
    assert len(records) == 4
    assert {(x["attempt"], x["stage"]) for x in records} == {
        (0, "initial-output-truncated"), (0, "continuation-terminal"),
        (0, "validated"), (1, "validated"),
    }
    assert {x["revision"] for x in records} == {1}
    assert {x["request_id"] for x in records} == {result["quality"]["request_id"]}
    assert all("-revision-1" in path.name for path in files)
    if stream:
        assert "".join(x["text"] for x in events if x["type"] == "delta") == "Silver Lantern"
        assert "Broken Heart" not in response.text
    stored = repository.get_session_with_messages(SESSION_ID)
    assert len(result["instructions"]) == 1
    assert [x["content"] for x in stored["messages"]] == [
        TITLE + "\n\nAdditional instruction 1:\nKeep all requirements.", "Silver Lantern"]
    assert accounting(repository) == ([("closed", 3, 0)], (1, 0, 1500))
    assert controller.capacity()["available"] == 1
