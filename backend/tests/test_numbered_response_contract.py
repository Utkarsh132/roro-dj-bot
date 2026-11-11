"""Regression for explicit numbered-step bounds, scope and buffered correction."""
import json

import pytest
from fastapi.testclient import TestClient

from app.main import app, get_orchestrator
from app.services.response_contract import contract_for_request, validate_response
from test_response_quality import service_for


TASK = "Explain a reversible compressor recovery test in exactly 3 numbered steps, with no introduction or conclusion."
GOOD = ("1. Loop the same phrase and observe gain reduction before each hit.\n"
        "2. Try a shorter release if reduction lingers, then restore it if pumping worsens.\n"
        "3. Match perceived loudness with downstream output trim and compare the same phrase.")
BULLETS = GOOD.replace("1. ", "- ").replace("2. ", "- ").replace("3. ", "- ")


@pytest.mark.parametrize("prefix,amount,comparison", [
    ("exactly 3", 3, "exact"), ("at most three", 3, "maximum"),
    ("up to 3", 3, "maximum"), ("fewer than four", 3, "maximum"),
    ("maximum of 3", 3, "maximum"), ("three", 3, "exact"),
])
def test_numbered_modifier_preserves_existing_exact_and_maximum_bounds(prefix, amount, comparison):
    contract = contract_for_request(f"Explain compressor recovery in {prefix} numbered steps, with no introduction or conclusion.")
    rules = {rule.rule: rule for rule in contract.constraints}
    assert rules["list_items"].amount == amount and rules["list_items"].comparison == comparison
    assert rules["numbered_list"].amount is None and rules["numbered_list"].target == "list_items"
    assert rules["list_only"].amount is None and rules["list_only"].target == "whole_answer"
    assert contract.requires_buffering
    assert not validate_response(GOOD, contract)
    shorter = "\n".join(GOOD.splitlines()[:2])
    assert bool(validate_response(shorter, contract)) == (comparison == "exact")


@pytest.mark.parametrize("data", [
    '"Give exactly 3 numbered steps, with no introduction or conclusion."',
    '‘Give exactly 3 numbered steps. Steps only.’',
    '> Give exactly 3 numbered steps. Steps only.',
    '```text\nMy request: Give exactly 3 numbered steps. Steps only.\n```',
    'Reference notes:\nGive exactly 3 numbered steps. Steps only.',
    'Project context:\nGive exactly 3 numbered steps. Steps only.',
])
def test_numbered_directives_inside_supplied_material_remain_data(data):
    contract = contract_for_request("Critique the clarity of this note.\n" + data)
    assert not contract.constraints


def test_live_numbered_request_resumes_after_reference_boundary():
    contract = contract_for_request("Reference notes:\nGive exactly 9 numbered steps.\nMy request: " + TASK)
    assert [rule.amount for rule in contract.constraints if rule.rule == "list_items"] == [3]


@pytest.mark.parametrize("message,advisory", [
    ("My pedal has exactly 3 numbered steps. Explain what its switch does.", "unscoped_list_count"),
    ("Give roughly 3 numbered steps about compressor recovery.", "ambiguous_list_count"),
    ("Do not use 3 numbered steps. Explain compressor recovery briefly.", "negated_count"),
])
def test_unscoped_ambiguous_and_negated_numbered_counts_are_advisory(message, advisory):
    contract = contract_for_request(message)
    assert advisory in contract.advisory
    assert not contract.constraints


@pytest.mark.parametrize("conflict", [
    "Give exactly 3 numbered steps and at most 2 steps. Steps only.",
    "Give exactly 3 numbered steps. Give exactly 5 steps. Steps only.",
])
def test_count_conflicts_do_not_hide_a_count_inside_format_rules(conflict):
    contract = contract_for_request(conflict)
    assert "conflicting_list_items" in contract.advisory
    assert not any(rule.rule == "list_items" for rule in contract.constraints)
    assert all(rule.amount is None for rule in contract.constraints)
    assert not validate_response("1. Observe recovery.\n2. Compare reversibly.", contract)


@pytest.mark.parametrize("candidate,violation", [
    ("\n".join(GOOD.splitlines()[:2]), "list_items"),
    (BULLETS, "numbered_list"),
    ("Here is the test:\n" + GOOD, "list_only"),
    (GOOD + "\nI hope that helps.", "list_only"),
    ("## Recovery test\n" + GOOD, "list_only"),
    ("Observe recovery.\nAdjust reversibly.\nCompare fairly.", "numbered_list"),
    ("1. Observe recovery.\n2. \n3. Compare fairly.", "numbered_list"),
])
def test_numbered_count_type_and_extra_text_are_independently_validated(candidate, violation):
    assert violation in {item.rule for item in validate_response(candidate, contract_for_request(TASK))}


@pytest.mark.parametrize("instruction", [
    "Steps only.", "Numbered steps only.", "Only the steps.", "Steps-only.",
    "No introduction or conclusion.", "No introduction. No conclusion.",
])
def test_explicit_list_only_wording_rejects_preamble(instruction):
    contract = contract_for_request("Give exactly 3 numbered steps for testing compressor recovery. " + instruction)
    assert "list_only" in {rule.rule for rule in contract.constraints}
    assert not validate_response(GOOD, contract)
    assert "list_only" in {item.rule for item in validate_response("A test follows.\n" + GOOD, contract)}


def test_numbered_items_allow_indented_continuations_and_do_not_invent_sequence_rules():
    candidate = ("7. Observe gain reduction.\n   Keep the same loop running. [KB1]\n\n"
                 "2) Try one reversible release change.\n   Restore it if pumping worsens.\n"
                 "9. Match perceived loudness and compare.\n[KB1, KB2]")
    assert not validate_response(candidate, contract_for_request(TASK))


def test_numbered_format_alone_does_not_imply_no_intro_or_bullets_for_plain_steps():
    contract = contract_for_request("Give exactly 3 numbered steps for testing recovery.")
    assert "list_only" not in {rule.rule for rule in contract.constraints}
    assert not validate_response("A test follows.\n" + GOOD, contract)
    assert not validate_response(BULLETS, contract_for_request("Give exactly 3 steps for testing recovery."))


@pytest.mark.parametrize("streaming", [False, True])
@pytest.mark.parametrize("repeated_failure", [False, True])
@pytest.mark.parametrize("bad", [BULLETS, "A rejected preface.\n" + GOOD, "\n".join(GOOD.splitlines()[:2])])
def test_real_endpoints_buffer_reject_correct_and_save_exactly_once(
        isolated_api_storage, monkeypatch, streaming, repeated_failure, bad):
    repository = isolated_api_storage
    service, provider = service_for(repository, monkeypatch, [bad, bad if repeated_failure else GOOD])
    saved = []
    original_save = repository.save_turn

    def save(*args, **kwargs):
        saved.append(args)
        return original_save(*args, **kwargs)

    monkeypatch.setattr(repository, "save_turn", save)
    app.dependency_overrides[get_orchestrator] = lambda: service
    try:
        with TestClient(app) as client:
            response = client.post("/api/v1/chat" + ("/stream" if streaming else ""),
                json={"session_id": "numbered-format-fixture", "message": TASK, "web": False})
        events = [json.loads(line) for line in response.text.splitlines()] if streaming else []
        assert len(provider.sessions) == 2
        assert provider.sessions[1].messages == provider.sessions[0].messages
        assert "Focused correction" in provider.sessions[1].response_contract_block
        if repeated_failure:
            if streaming:
                assert response.status_code == 200
                assert events[-1]["type"] == "error" and events[-1]["code"] == "response_constraint_failed"
                assert not any(event["type"] in {"delta", "done"} for event in events)
            else:
                assert response.status_code == 422 and response.json()["code"] == "response_constraint_failed"
            assert not saved
        else:
            assert response.status_code == 200
            accepted = events[-1]["response"] if streaming else response.json()
            assert accepted["reply"] == GOOD
            assert accepted["quality"]["buffered"] and accepted["quality"]["retry_count"] == 1
            assert set(accepted["quality"]["rule_ids"]) == {"list_items", "numbered_list", "list_only"}
            assert len(saved) == 1
            assert accepted["performance"]["api_entry_to_first_delta_ms"] >= accepted["performance"]["api_entry_to_acceptance_ms"]
            if streaming:
                assert "".join(event["text"] for event in events if event["type"] == "delta") == GOOD
                delta_index = next(index for index, event in enumerate(events) if event["type"] == "delta")
                assert events[delta_index - 1] == {"type": "status", "stage": "saving"}
        stored = repository.get_session_with_messages("numbered-format-fixture")["messages"]
        assert [item["content"] for item in stored] == ([] if repeated_failure else [TASK, GOOD])
    finally:
        app.dependency_overrides.pop(get_orchestrator, None)
