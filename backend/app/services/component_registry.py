"""Administrative inventory and truthful per-response component attribution.

The file describes implemented capabilities. It neither loads models nor accepts
paths/IDs from user requests. Availability is not proof that a model is loaded;
live readiness must be supplied by the existing provider probe. Historical
adapters are inventory only and cannot be enabled through the disable control.
"""
from functools import lru_cache
import importlib.util
import json
from pathlib import Path


REGISTRY_PATH = Path(__file__).resolve().parents[1] / "component_registry.json"
DISABLABLE_COMPONENTS = frozenset({"pronunciation.reference", "theory.calculator", "audio.dsp",
    "retrieval.knowledge", "retrieval.web", "plan.set", "workflow.lyrics"})


@lru_cache(maxsize=1)
def definitions() -> dict:
    return json.loads(REGISTRY_PATH.read_text())


def component_enabled(settings, component_id: str) -> bool:
    disabled = {part.strip() for part in getattr(settings, "disabled_component_ids", "").split(",") if part.strip()}
    row = next((row for row in definitions()["components"] if row["id"] == component_id), None)
    return bool(row and row["enabled"] and component_id not in disabled)


def registry_snapshot(settings, *, provider_ready: bool | None = None) -> dict:
    """Safe local inventory; provider_ready does not attest an adapter/revision.

    `loaded` is null when the application cannot determine residency. Version
    and artifact hashes are inspected administrative declarations, not a remote
    provider attestation. A completed request alone identifies the provider;
    runtime launch provenance establishes the actual weights independently.
    """
    result = json.loads(json.dumps(definitions()))
    for row in result["components"]:
        dependency = row.get("dependency")
        installed = all(importlib.util.find_spec(name) is not None for name in dependency or [])
        if row.get("adapter"):
            installed = (Path(__file__).resolve().parents[2] / row["adapter"]["path"]).is_file()
        elif row["id"] == "text.gemma.base":
            # Do not expose an account-specific cache path or open arbitrary
            # model directories. Presence was captured in the artifact record.
            installed = row["artifact_inventory"]["installed_when_inspected"]
        enabled = component_enabled(settings, row["id"])
        selected_provider = row.get("provider") == settings.model_provider.lower()
        is_model = row["category"] == "language_model"
        row["state"] = {"registered": True, "installed": installed,
            "enabled": enabled, "available": bool(installed and enabled and (not is_model or selected_provider and provider_ready is True)),
            "loaded": None if is_model else False, "selected_for_request": False,
            "experimental": row["experimental"], "approved_for_serving": row["approved_for_serving"],
            "readiness": "provider_reachable_weights_unattested" if is_model and selected_provider and provider_ready is True
                else "provider_unreachable" if is_model and selected_provider and provider_ready is False
                else "not_probed" if is_model else "ready" if installed and enabled else "disabled_or_missing"}
    return result


def contribution(component_id: str, role: str, evidence_ids=()) -> dict:
    row = next((row for row in definitions()["components"] if row["id"] == component_id), None)
    if row is None:
        raise ValueError("Unregistered component contribution")
    return {"component_id": component_id, "version": row["version"], "role": role,
            "evidence_ids": list(dict.fromkeys(str(value) for value in evidence_ids))}


def contributed_components(session, provider_name: str, sources, *, generated: bool = False,
                           lyric_workflow: bool = False) -> list[dict]:
    """Attribute selected execution/evidence, not the entire installed library."""
    result = [contribution("orchestration.acceptance", "validation_and_acceptance")]
    if generated:
        model_id = {"mlx": "text.gemma.base", "ollama": "text.ollama", "fallback": "text.fallback"}.get(provider_name)
        if model_id:
            result.append(contribution(model_id, "language_generation"))
        if lyric_workflow:
            result.append(contribution("workflow.lyrics", "task_specific_guidance"))
    direct_id = {"guided": "workflow.guided", "planner": "plan.set", "studio": "studio.state",
                 "capability": "boundary.supported", "evidence": "boundary.supported", "theory": "theory.calculator"}.get(provider_name)
    if direct_id:
        result.append(contribution(direct_id, "application_reply"))
    if session.tool_evidence and not any(row["component_id"] == "theory.calculator" for row in result):
        result.append(contribution("theory.calculator", "verified_calculation", [item.id for item in session.tool_evidence]))
    if session.pronunciation_evidence:
        result.append(contribution("pronunciation.reference", "pronunciation_evidence"))
    audio = getattr(session, "audio_evidence", [])
    if audio:
        result.append(contribution("audio.dsp", "application_reply" if provider_name == "audio"
                                   else "owned_audio_measurements", [item.analysis_id for item in audio]))
    # Only cards cited in the accepted answer count as externally contributed
    # facts; uncited retrieval candidates remain request telemetry.
    for kind, component_id in (("web", "retrieval.web"), ("knowledge", "retrieval.knowledge")):
        markers = [source.marker for source in sources if source.kind == kind and source.marker
                   and not (source.provenance and source.provenance.get("accent"))]
        if markers:
            result.append(contribution(component_id, "cited_evidence", markers))
    return result
