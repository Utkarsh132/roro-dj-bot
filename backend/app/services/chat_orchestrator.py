import asyncio
import copy
import logging
import re
import time
import hashlib
import json
from contextlib import aclosing
from uuid import uuid4
import httpx
from app.schemas import ChatRequest, ChatResponse, ResponseQuality, ComponentContribution
from app.services.chat import MLXProvider, get_provider
from app.services.exceptions import KnowledgeError, ProviderError, WebSearchError, ResponseConstraintError, SessionConflictError, AuthenticationError
from app.services.profile import adapt_profile
from app.services.rag import cited_knowledge_sources, has_sourced_topic, knowledge_block
from app.services.roles import ROLE_ACTIONS
from app.services.evaluation_capture import capture_candidate
from app.services.response_contract import contract_for_request, guided_question, scoped_request, validate_response, repair_context, advisory_evidence
from app.services.response_contract import instruction_text
from app.services.production_claims import production_claim_rules, validate_production_claims, validate_audio_claims, audio_claims_require_buffering
from app.services.evidence_router import try_publication_boundary, try_audio_measurements
from app.services.set_planner import plan_context, plan_for_request, render_plan
from app.services.theory_router import try_theory
from app.services.theory_evidence import evidence_for_request as theory_evidence_for_request
from app.services.theory_evidence import render_facts, evidence_context as theory_context, validate_explanation, requires_generation
from app.services.studio_router import try_studio_state, standalone_studio_request
from app.services.capability_router import try_capability_boundary, try_greeting
from app.services.pronunciation import evidence_for_request, sources_for_evidence, evidence_context, render_pair, standalone_pair_task
from app.services.web import build_query, format_web_block, needs_web, requires_fresh_web, search_web, web_enabled
from app.services.web import retrieve_web
from app.services.lookup_intent import lookup_allowed
from app.services.web_grounding import validate_web_answer, page_supported, evidence_limitation
from app.services.public_followup import public_followup_query
from app.services.discography_requests import discography_request
from app.services.music_catalogue import lookup_discography, render_discography
from app.services.component_registry import component_enabled, contributed_components
from app.services.owned_audio import evidence_context as audio_context
from app.schemas import AudioEvidence
from app.services.generation_lifecycle import drained_provider_text, owned_thread, ProviderDrainError, settle
from app.services.completion_recovery import ContinuationBoundaryError, BoundedSubmissionRefused
from app.services.admission import reserve_generation_pass
from app.services.request_timing import timing_stage, timing_correlation, timing_snapshot, mark_timing
from app.services.content_timing import (
    create_content_observer, observe_content, content_snapshot, numeric_metrics, diagnostic_log,
)

logger = logging.getLogger(__name__)

class ChatOrchestrator:
    def __init__(self, settings, repository, *, acceptance_guard=None, drain_provider=False,
                 mlx_client_scope=None):
        self.settings = settings
        self.repository = repository
        self.acceptance_guard = acceptance_guard
        self.drain_provider = drain_provider
        self.mlx_client_scope = mlx_client_scope

    def _check_current_revision(self):
        check = getattr(self.acceptance_guard, "check_current", None)
        if check is not None:
            check()

    async def _authorize_extra_generation(self, request, version):
        """Recheck the same owned task; never create/refresh its prompt envelope."""
        self._check_current_revision()
        with timing_stage('continuation_authorization'):
            if getattr(self.repository, 'auth', None) is None:
                raise AuthenticationError('An authenticated scope is required')
            await owned_thread(self.repository.authorize_session, request.session_id,
                               expected_version=version)
            if request.audio_analysis_id:
                await owned_thread(self.repository.resolve_audio_analysis, request.audio_analysis_id)
        self._check_current_revision()

    async def handle_chat(self, request: ChatRequest) -> ChatResponse:
        # Both endpoints consume the same acceptance/persistence lifecycle.
        async for event in self.stream_chat(request):
            if event["type"] == "done":
                return ChatResponse.model_validate(event["response"])
        raise ProviderError("Model provider unavailable")

    async def authorize_audio_reference(self, request):
        """Preflight private references before model admission or stream headers.

        An accepted replay is immutable history; later analysis revocation ends
        new use, while restoring that already accepted answer remains allowed.
        """
        if not request.audio_analysis_id:
            return
        if request.client_turn_id:
            accepted = await asyncio.to_thread(self.repository.get_accepted_turn, request.session_id,
                str(request.client_turn_id), request_fingerprint(request))
            if accepted is not None:
                return
        await asyncio.to_thread(self.repository.resolve_audio_analysis, request.audio_analysis_id)

    async def _prepare(self, request, context):
        with timing_stage("audio_evidence_load"):
            audio = (AudioEvidence.model_validate(await asyncio.to_thread(
                self.repository.resolve_audio_analysis, request.audio_analysis_id))
                if request.audio_analysis_id else None)
        with timing_stage("history_load"):
            session, version = await asyncio.to_thread(self.repository.load_runtime, request.session_id, request.role)
        if self.settings.env == "evaluation" and self.settings.evaluation_capture_dir:
            session._evaluation_capture = {"session_id": request.session_id, "request_id": context["request_id"],
                                           "revision": context.get("revision", 0), "attempt": 0}
        # Browser EQ/playback settings are supplied context, never authority for
        # measured BPM/key/levels. Only an owned server analysis carries facts.
        session.studio = request.studio.model_copy(update={"metrics": None}) if request.studio else None
        session.audio_evidence = [audio] if audio else []
        audio_facts = (try_audio_measurements(request.effective_message, audio)
                       if component_enabled(self.settings, "audio.dsp") else None)
        contract = contract_for_request(request.message, session.messages,
            initial_guided=session.profile.preferences.get("guided_questions") == "on",
            initial_no_lyrics=session.profile.preferences.get("lyric_drafting") == "paused",
            initial_lyric_permission=session.profile.guided_state.lyric_permission,
            ordered_instructions=(item.text for item in request.instructions))
        if (contract.output_kind != "answer" or contract.advisory or contract.transformation_target
                or any(rule.rule not in {"words", "questions"} or rule.comparison != "maximum"
                       for rule in contract.constraints)):
            audio_facts = None
        session.profile.preferences["guided_questions"] = "on" if contract.guided else "off"
        session.profile.preferences["lyric_drafting"] = "paused" if contract.no_lyrics else "allowed_on_request"
        session.profile.guided_state.lyric_permission = contract.creative_permission
        active_request = contract.active_request
        adapt_profile(session, active_request)
        previous = next((m["content"] for m in reversed(session.messages) if m["role"] == "user"), None)
        catalogue_request = discography_request(active_request, session.messages)
        followup_query = public_followup_query(active_request, session.messages)
        query = followup_query or build_query(active_request, scoped_request(previous) if previous else None)
        supplied_state_read = standalone_studio_request(active_request) and session.studio is not None
        session.web_required = bool(catalogue_request is None and not (supplied_state_read or audio_facts is not None) and (followup_query or needs_web(active_request)
            and (requires_fresh_web(active_request) or not has_sourced_topic(query))))
        if not component_enabled(self.settings, "workflow.lyrics"):
            from dataclasses import replace
            contract = replace(contract, creative_context="")
        session.response_contract_block = contract.context()
        if audio:
            session.response_contract_block += audio_context(audio)
        theory_started = time.monotonic()
        session.tool_evidence = theory_evidence_for_request(active_request, session.messages) if component_enabled(self.settings, "theory.calculator") else []
        session.theory_ms = elapsed(theory_started)
        if session.tool_evidence:
            session.response_contract_block += theory_context(session.tool_evidence)
            logger.info("chat.theory_evidence", extra={**context,
                "rule_ids": [result.id for result in session.tool_evidence],
                "lookup_statuses": [result.status for result in session.tool_evidence]})
        plan = plan_for_request(active_request, session.messages) if component_enabled(self.settings, "plan.set") else None
        session.plan_block = plan_context(plan)
        fact_parts = [render_facts(session.tool_evidence)] if session.tool_evidence else []
        if session.web_required:
            studio_facts = try_studio_state(active_request, session.studio)
            if studio_facts:
                fact_parts.append(studio_facts)
            if plan is not None and not session.tool_evidence:
                fact_parts.append(render_plan(plan, active_request))
        direct_reply = (try_studio_state(active_request, session.studio) if supplied_state_read
                        else guided_question(contract, session))
        if session.web_required:
            # A fresh factual subrequest takes precedence over guided/direct
            # routing. Tools still compute independently available facts.
            direct_reply = None
        direct_provider = ("studio" if supplied_state_read else "guided") if direct_reply is not None else None
        catalogue_sources = []
        if catalogue_request is not None:
            # Complete-list tasks must not fall back to a few names from model
            # memory. The public catalogue owns membership and classification.
            if catalogue_request.clarification:
                direct_reply, direct_provider = catalogue_request.clarification, "evidence"
            elif not (request.web and web_enabled() and component_enabled(self.settings, "retrieval.web")):
                direct_reply = "The music catalogue connection is disabled, so I can’t verify a complete album list."
                direct_provider = "evidence"
                session.retrieval = {"provider": "musicbrainz", "attempted": False, "status": "disabled",
                                     "cache_status": "none", "failure_category": "search_disabled"}
            else:
                with timing_stage("music_catalogue"):
                    catalogue = await lookup_discography(catalogue_request, self.settings)
                direct_reply, catalogue_sources = render_discography(catalogue_request, catalogue)
                direct_provider = "catalogue" if catalogue_sources else "evidence"
                session.retrieval = {"provider": "musicbrainz", "attempted": catalogue.status != "disabled",
                    "status": catalogue.status, "cache_status": "hit" if catalogue.cached else "miss",
                    "result_count": len(catalogue.groups), "verified_count": len(catalogue_sources),
                    "failure_category": None if catalogue.complete else "catalogue_" + catalogue.status}
        if direct_reply is None and audio_facts is not None and not session.web_required and not session.tool_evidence:
            direct_reply, direct_provider = audio_facts, "audio"
        if direct_reply is None and not session.web_required and session.tool_evidence and not requires_generation(active_request, session.tool_evidence):
            direct_reply, direct_provider = render_facts(session.tool_evidence), "theory"
        if direct_reply is None and not session.web_required and plan is not None and not session.tool_evidence:
            direct_reply, direct_provider = render_plan(plan, active_request), "planner"
        if direct_reply is None and not session.web_required and not session.tool_evidence:
            direct_reply = try_studio_state(active_request, session.studio)
            if direct_reply is not None:
                direct_provider = "studio"
        if direct_reply is None and not session.web_required and not session.tool_evidence:
            direct_reply = try_capability_boundary(contract.instruction_text, request.studio)
            if direct_reply is not None:
                direct_provider = "capability"
        if direct_reply is None and not session.web_required and not session.tool_evidence and not session.messages:
            # A standalone first greeting needs no inference. Match the raw
            # turn so quoted/reference material cannot become a greeting.
            # It still uses shared validation, authorization and atomic saving.
            direct_reply = try_greeting(request.effective_message)
            if direct_reply is not None:
                direct_provider = "greeting"
        if direct_reply is None and not session.web_required and not session.tool_evidence:
            direct_reply = try_publication_boundary(contract.instruction_text)
            if direct_reply is not None:
                direct_provider = "evidence"
        if direct_reply is None and not session.web_required and not session.tool_evidence and component_enabled(self.settings, "theory.calculator"):
            direct_reply = try_theory(active_request)
            if direct_reply is not None:
                direct_provider = "theory"
        pronunciation = None
        if direct_reply is None and component_enabled(self.settings, "pronunciation.reference"):
            with timing_stage("pronunciation"):
                pronunciation = await asyncio.to_thread(evidence_for_request, active_request, contract.instruction_text)
            session.pronunciation_evidence = pronunciation
            # An inherited maximum-question ceiling does not require model
            # generation for a factual reply with zero questions. All rules
            # still pass through the shared validator before persistence.
            pair_constraints = all(rule.rule == 'questions' and rule.comparison == 'maximum' for rule in contract.constraints)
            if pronunciation and not session.web_required and standalone_pair_task(pronunciation, contract.instruction_text) and pair_constraints:
                direct_reply = render_pair(pronunciation, sources_for_evidence(pronunciation, 1))
                direct_provider = "pronunciation"
        knowledge_query = active_request[:700]
        if contract.lyrics_requested or any(term in contract.instruction_text.casefold()
                                           for term in ("lyric", "rhyme", "prosody", "chorus title")):
            # Scene words inside quoted lyrics should not outrank the requested
            # craft skill. Keep the original text in model history for critique.
            knowledge_query = "lyric craft " + contract.instruction_text
            if previous:
                knowledge_query += "\nPrior lyric task: " + instruction_text(previous)[:400]
            knowledge_query = knowledge_query[:700]
        sources = []
        attempted = bool(session.web_required and request.web and lookup_allowed(active_request)
                         and web_enabled() and component_enabled(self.settings, "retrieval.web"))
        if session.web_required and not attempted:
            session.retrieval = {"provider": "disabled", "attempted": False, "status": "disabled",
                "cache_status": "none", "failure_category": "search_disabled"}
        logger.info("chat.web", extra={**context, "attempted": attempted})
        async def retrieve_request_web():
            if not attempted:
                return []
            try:
                report = await retrieve_web(query)
                session.retrieval = report.telemetry()
                logger.info("chat.retrieval", extra={**context, "retrieval": session.retrieval})
                return report.results
            except (WebSearchError, httpx.HTTPError, OSError, RuntimeError, ValueError, TimeoutError) as exc:
                logger.warning("chat.web_degraded", extra={**context, "error_type": type(exc).__name__})
                session.retrieval = {"provider": "unknown", "attempted": True, "status": "failed",
                    "cache_status": "miss", "failure_category": "retrieval_error"}
                return []
        async def retrieve_knowledge():
            if direct_reply is not None or not component_enabled(self.settings, "retrieval.knowledge") or re.search(r"\brecall\s+my\s+(?:genre|tempo|bpm|key)\b", contract.instruction_text, re.I):
                return "", []
            try:
                with timing_stage("knowledge_retrieval"):
                    return await knowledge_block(knowledge_query)
            except (KnowledgeError, httpx.HTTPError, OSError, RuntimeError, ValueError) as exc:
                logger.warning("chat.knowledge_degraded", extra={**context, "error_type": type(exc).__name__})
                return "", []
        sources, (session.kb_block, session.kb_sources) = await asyncio.gather(
            retrieve_request_web(), retrieve_knowledge())
        if catalogue_sources:
            sources = catalogue_sources
        for i, source in enumerate(sources, 1):
            source.setdefault("marker", f"[{i}]")
        if pronunciation:
            cards = sources_for_evidence(pronunciation, len(session.kb_sources) + 1)
            session.kb_sources.extend(cards)
            session.response_contract_block += evidence_context(pronunciation, cards)
            if session.web_required and pronunciation.get("comparisons"):
                fact_parts.append(render_pair(pronunciation, cards))
            logger.info("chat.pronunciation", extra={**context, "lookup_statuses": [r['status'] for r in pronunciation['words']],
                "comparison_count": len(pronunciation['comparisons']), "accent_key": pronunciation['accent_key']})
        session.application_facts = "\n\n".join(p for p in fact_parts if p)
        if session.web_required and not any(page_supported(source) for source in sources):
            # Retain independently supported tools even when discovery fails.
            facts = session.application_facts
            direct_reply = (facts + "\n\n" if facts else "") + evidence_limitation(bool(facts))
            direct_provider = "evidence"
        session.web_block = format_web_block(sources, attempted)
        session.messages.append({"role": "user", "content": request.effective_message})
        return session, version, direct_reply, direct_provider, sources, contract

    async def _finish(self, request, session, version, reply, provider_name, sources, quality=None, performance=None):
        response = ChatResponse(session_id=request.session_id, reply=reply, role=request.role,
            profile=session.profile, provider=provider_name, suggested_actions=ROLE_ACTIONS[request.role],
            original_request=request.message if request.steerable else None,
            instructions=request.instructions,
            pronunciation=session.pronunciation_evidence,
            tool_evidence=session.tool_evidence, audio_evidence=session.audio_evidence,
            retrieval=session.retrieval,
            quality=quality, performance=performance or {},
            sources=[{**s, "kind": "web", "marker": s.get("marker", f"[{i}]")}
                     for i, s in enumerate(sources, 1) if (s.get("marker") or f"[{i}]") in cited_markers(reply)]
                    + cited_knowledge_sources(reply, session.kb_sources))
        response.components = [ComponentContribution.model_validate(row) for row in contributed_components(session, provider_name, response.sources,
            generated=bool(getattr(session, "accepted_generation", False)),
            lyric_workflow=bool(getattr(session, "lyric_workflow_used", False)))]
        if response.retrieval:
            response.retrieval.used_source_count = sum(s.kind == "web" for s in response.sources)
        replay_args = {}
        if request.client_turn_id:
            replay_args = dict(client_turn_id=str(request.client_turn_id),
                request_fingerprint=request_fingerprint(request), response_data=response.model_dump(mode="json"))
        await asyncio.sleep(0)
        try:
            await owned_thread(self.repository.save_turn, request.session_id, session, request.effective_message, reply,
                                    version, sources=response.sources, tool_evidence=response.tool_evidence,
                                    audio_evidence=response.audio_evidence, components=response.components,
                                    **({"acceptance_guard": self.acceptance_guard} if self.acceptance_guard else {}), **replay_args)
        except SessionConflictError:
            if not request.client_turn_id:
                raise
            accepted = await asyncio.to_thread(self.repository.get_accepted_turn, request.session_id,
                str(request.client_turn_id), request_fingerprint(request))
            if accepted is None:
                raise
            response = ChatResponse.model_validate(accepted)
            response.performance["idempotency_replay"] = 1
        return response

    async def stream_chat(self, request):
        started = time.monotonic()
        context = {"request_id": uuid4().hex, "session_id": request.session_id, "role": request.role.value,
                   **timing_correlation()}
        # A logical turn and its revisions share a transport correlation without
        # publishing instructions, prompt text or another account identifier.
        context["revision"] = len(request.instructions)
        if request.client_turn_id:
            context["client_turn_id"] = str(request.client_turn_id)
        trace_context = {key: context[key] for key in ("request_id", "revision", "client_turn_id") if key in context}
        logger.info("chat.stream_start", extra=context)
        outcome = "cancelled"
        timings = {}
        generation_metrics, retry_metrics, continuation_metrics = {}, {}, {}
        delta_timing = create_content_observer("api_delta_dispatch", clock=time.monotonic, started=started)
        try:
            yield {"type": "status", "stage": "preparing"}
            if request.client_turn_id:
                accepted = await asyncio.to_thread(self.repository.get_accepted_turn, request.session_id,
                    str(request.client_turn_id), request_fingerprint(request))
                if accepted is not None:
                    response = ChatResponse.model_validate(accepted)
                    response.performance.update(idempotency_replay=1, replay_ms=elapsed(started))
                    await asyncio.sleep(0)
                    mark_timing("entry_to_first_delta")
                    mark_timing("entry_to_acceptance")
                    # The original accepted quality ID is immutable; this
                    # request's HTTP ID lives in the response header/log.
                    response.performance.update(timing_snapshot())
                    observe_content(delta_timing, len(response.reply))
                    yield {"type": "delta", "text": response.reply}
                    response.performance.update(content_snapshot(delta_timing))
                    outcome = "replayed"
                    yield {"type": "done", "response": response.model_dump(mode="json")}
                    return
            if (request.web and lookup_allowed(request.effective_message) and web_enabled() and needs_web(scoped_request(request.effective_message))
                    and not (request.studio is not None and standalone_studio_request(request.effective_message))):
                yield {"type": "status", "stage": "retrieving"}
            session, version, direct_reply, direct_provider, sources, contract = await self._prepare(request, context)
            timings = {"preparation_ms": elapsed(started), "initial_generation_ms": 0,
                       "validation_ms": 0, "correction_ms": 0, "persistence_ms": 0,
                       "continuation_preparation_ms": 0, "continuation_ms": 0,
                       "theory_ms": session.theory_ms}
            if session.retrieval:
                timings.update(search_ms=session.retrieval.get("search_ms", 0),
                    page_verification_ms=session.retrieval.get("verification_ms", 0))
            first_text_ms = None
            generation_metrics = {}
            retry_metrics = {}
            retry_reasons = []
            retry_count = 0
            continuation_count = 0
            continuation_prefix = ''
            production_rules = production_claim_rules(contract, session.kb_sources)
            audio_claim_guard = audio_claims_require_buffering(request)
            buffered = (contract.requires_buffering or direct_reply is not None or bool(session.tool_evidence)
                        or bool(session.audio_evidence) or session.web_required or bool(production_rules) or audio_claim_guard)
            timings.update(
                path_application=int(direct_reply is not None),
                path_model_streamed=int(direct_reply is None and not buffered),
                path_model_buffered=int(direct_reply is None and buffered),
                buffered_constraints=int(bool(contract.constraints or contract.transformation_target)),
                buffered_output_kind=int(contract.output_kind != "answer"),
                buffered_lyric_policy=int(bool(contract.no_lyrics or re.search(
                    r"\b(?:critique|lyrics?|verse|chorus|hook)\b", contract.instruction_text, re.I))),
                buffered_application=int(direct_reply is not None),
                buffered_tool=int(bool(session.tool_evidence)),
                buffered_audio=int(bool(session.audio_evidence)),
                buffered_audio_claims=int(audio_claim_guard),
                buffered_production=int(bool(production_rules)),
                buffered_web=int(bool(session.web_required)))
            used_fallback = bool(session.web_required and direct_provider == "evidence"
                or session.retrieval and session.retrieval.get("provider") == "musicbrainz"
                and session.retrieval.get("status") != "success")
            factual_block = session.application_facts
            rules = [r.rule for r in contract.constraints]
            rules.extend(production_rules)
            if audio_claim_guard:
                rules.append("audio_measurement_provenance")
            if session.tool_evidence:
                rules.append("theory_grounding")
            if session.web_required:
                rules.append("web_grounding")
            if contract.transformation_target:
                rules.append("unchanged_transformation")
            if contract.no_lyrics:
                rules.append("lyric_permission")
            if direct_reply is not None:
                reply, provider_name = direct_reply, direct_provider
                yield {"type": "status", "stage": "validating"}
                check = time.monotonic()
                violations = validate_response(reply, contract) + validate_production_claims(reply, contract, session.kb_sources) + validate_audio_claims(reply, session.audio_evidence, request=request, tool_evidence=session.tool_evidence)
                timings["validation_ms"] += elapsed(check)
                if violations:
                    raise ResponseConstraintError([v.rule for v in violations], request_id=context["request_id"])
            else:
                provider = get_provider(self.settings)
                if self.mlx_client_scope is not None and isinstance(provider, MLXProvider):
                    provider.bind_client_scope(self.mlx_client_scope)
                provider_name = provider.name
                candidate_session = session
                for attempt in range(2):
                    self._check_current_revision()
                    if hasattr(candidate_session, "_evaluation_capture"):
                        candidate_session._evaluation_capture["attempt"] = attempt
                    attempt_provider = provider
                    if attempt and isinstance(provider, MLXProvider):
                        # Keep the selected original wire intact for ordinary
                        # and post-tail repairs; only append ephemeral context.
                        await self._authorize_extra_generation(request, version)
                        bounded = bool(continuation_count or self.settings.copilot_bounded_continuation_enabled)
                        try:
                            with timing_stage('provider_prompt_count' if bounded else 'provider_prompt_build'):
                                attempt_provider = await provider.prepare_correction(candidate_session, bounded=bounded)
                        except ContinuationBoundaryError:
                            raise ResponseConstraintError(['incomplete_output'], attempt, context['request_id']) from None
                        await self._authorize_extra_generation(request, version)
                    # Acknowledged budget ownership precedes model work. An
                    # update can win while that durable reservation is joined.
                    pass_ordinal = await reserve_generation_pass()
                    self._check_current_revision()
                    yield {"type": "status", "stage": "correcting" if attempt else "generating"}
                    attempt_start = time.monotonic()
                    parts = []
                    try:
                        # complete-only adapters (including test doubles) are
                        # supported; real providers enforce terminal signals.
                        if hasattr(attempt_provider, "metrics"):
                            attempt_provider.metrics = {}
                        output_stream = (authorized_extra_text(attempt_provider, candidate_session,
                            request.effective_message,
                            lambda: self._authorize_extra_generation(request, version))
                            if continuation_count or self.settings.copilot_public_signed_in else
                            (drained_provider_text if self.drain_provider else provider_text)(
                                attempt_provider, candidate_session, request.effective_message))
                        async with aclosing(output_stream) as output:
                            async for text in output:
                                parts.append(text)
                                if not buffered:
                                    if first_text_ms is None:
                                        first_text_ms = elapsed(started)
                                    mark_timing("entry_to_first_delta")
                                    observe_content(delta_timing, len(text))
                                    yield {"type": "delta", "text": text}
                        timings["correction_ms" if attempt else "initial_generation_ms"] = elapsed(attempt_start)
                        metrics = dict(getattr(attempt_provider, "metrics", {}))
                        raw_explanation = "".join(parts)
                        explanation = raw_explanation.strip()
                        if not explanation and not metrics.get('output_truncated'):
                            raise ProviderError("Provider returned an empty response")
                        reply = factual_block + "\n\n" + explanation if factual_block else explanation
                    except ProviderDrainError:
                        raise
                    except BoundedSubmissionRefused:
                        raise ResponseConstraintError(['incomplete_output'], attempt, context['request_id']) from None
                    except (ProviderError, httpx.HTTPError, ValueError, KeyError, TypeError, RuntimeError) as exc:
                        logger.exception("chat.provider_failed", extra={**context, "error_type": type(exc).__name__,
                            "failure_category": "correction_provider" if attempt else "initial_provider",
                            "performance": {**timings, "attempt_ms": elapsed(attempt_start), "total_ms": elapsed(started)},
                            "retry_count": attempt})
                        raise ProviderError("Model provider unavailable") from exc
                    finally:
                        # Capture terminal/failure diagnostics too: a length
                        # finish may throw before normal validation or saving.
                        observed_metrics = numeric_metrics(getattr(attempt_provider, "metrics", {}))
                        if attempt:
                            retry_metrics = observed_metrics
                        else:
                            generation_metrics = observed_metrics
                        diagnostic_log(logger, "chat.content_timing", {
                            **trace_context, "provider": provider_name, "retry_count": attempt,
                            "buffered": buffered, "performance": observed_metrics})
                    timings["correction_ms" if attempt else "initial_generation_ms"] = elapsed(attempt_start)
                    if attempt:
                        retry_metrics = metrics
                    else:
                        generation_metrics = metrics
                    if metrics.get('output_truncated'):
                        await asyncio.to_thread(capture_candidate, self.settings, request.session_id,
                            context['request_id'], attempt, raw_explanation, session.tool_evidence, [], timings,
                            stage='correction-output-truncated' if attempt else 'initial-output-truncated',
                            pass_ordinal=pass_ordinal, provider_metrics=numeric_metrics(metrics),
                            revision=context['revision'])
                        if (attempt or pass_ordinal != 1
                                or not self.settings.copilot_bounded_continuation_enabled
                                or not isinstance(provider, MLXProvider)):
                            raise ResponseConstraintError(['incomplete_output'], attempt, context['request_id'])
                        self._check_current_revision()
                        yield {'type': 'status', 'stage': 'continuing'}
                        preparation = time.monotonic()
                        try:
                            await self._authorize_extra_generation(request, version)
                            with timing_stage('provider_prompt_count'):
                                tail_provider, envelope = await provider.prepare_continuation(raw_explanation)
                            await self._authorize_extra_generation(request, version)
                            await reserve_generation_pass(expected_previous=1)
                            self._check_current_revision()
                        except ContinuationBoundaryError:
                            raise ResponseConstraintError(['incomplete_output'], attempt, context['request_id']) from None
                        finally:
                            timings['continuation_preparation_ms'] += elapsed(preparation)
                        tail_started = time.monotonic()
                        tail_parts = []
                        try:
                            # The tail is never provisionally displayed. Stop,
                            # expiry and ownership/version changes drain this
                            # exact native owner before releasing the permit.
                            async with aclosing(authorized_extra_text(tail_provider, candidate_session,
                                    request.effective_message,
                                    lambda: self._authorize_extra_generation(request, version))) as output:
                                async for text in output:
                                    tail_parts.append(text)
                        except ProviderDrainError:
                            raise
                        except BoundedSubmissionRefused:
                            raise ResponseConstraintError(['incomplete_output'], attempt, context['request_id']) from None
                        except (ProviderError, httpx.HTTPError, ValueError, KeyError, TypeError, RuntimeError) as exc:
                            logger.exception('chat.provider_failed', extra={**context, 'provider': provider_name,
                                'error_type': type(exc).__name__, 'failure_category': 'continuation_provider'})
                            raise ProviderError('Model provider unavailable') from exc
                        finally:
                            timings['continuation_ms'] += elapsed(tail_started)
                            continuation_metrics = numeric_metrics(getattr(tail_provider, 'metrics', {}))
                            diagnostic_log(logger, 'chat.content_timing', {**trace_context,
                                'provider': provider_name, 'retry_count': attempt, 'buffered': True,
                                'performance': {**continuation_metrics, 'continuation_attempt': 1}})
                        # Preserve explicitly enabled synthetic evaluation evidence before
                        # any length/framing refusal; never add a tail to normal history.
                        await asyncio.to_thread(capture_candidate, self.settings, request.session_id,
                            context['request_id'], attempt, ''.join(tail_parts), session.tool_evidence, [], timings,
                            stage='continuation-terminal', pass_ordinal=pass_ordinal + 1,
                            provider_metrics=continuation_metrics, revision=context['revision'])
                        if continuation_metrics.get('output_truncated'):
                            raise ResponseConstraintError(['incomplete_output'], attempt, context['request_id'])
                        try:
                            explanation = envelope.merge(''.join(tail_parts))
                        except ContinuationBoundaryError:
                            raise ResponseConstraintError(['incomplete_output'], attempt, context['request_id']) from None
                        await self._authorize_extra_generation(request, version)
                        continuation_prefix = envelope.prefix
                        continuation_count = 1
                        rules.append('continuation_boundary')
                        reply = factual_block + '\n\n' + explanation if factual_block else explanation
                    self._check_current_revision()
                    yield {"type": "status", "stage": "validating"}
                    check = time.monotonic()
                    violations = (validate_response(reply, contract)
                        + validate_production_claims(reply, contract, session.kb_sources)
                        + validate_audio_claims(reply, session.audio_evidence, request=request, tool_evidence=session.tool_evidence)
                        + validate_explanation(explanation, session.tool_evidence)
                        + validate_web_answer(explanation, sources, session.web_required, session.kb_sources))
                    timings["validation_ms"] += elapsed(check)
                    await asyncio.to_thread(capture_candidate, self.settings, request.session_id,
                        context["request_id"], attempt, explanation, session.tool_evidence, violations, timings,
                        revision=context['revision'])
                    logger.info("chat.validation", extra={**context, "provider": provider_name,
                        "rule_ids": rules, "violation_count": len(violations),
                        "retry_count": attempt, "reason_ids": [v.rule for v in violations],
                        "violations": [{"rule": v.rule, "expected": v.expected, "actual": v.actual} for v in violations]})
                    if not violations:
                        break
                    # A late guard on an ordinary visible response cannot safely
                    # turn into a correction mixed with already emitted deltas.
                    if attempt and any(v.rule.startswith("web_") for v in violations):
                        reply = (factual_block + "\n\n" if factual_block else "") + evidence_limitation(bool(factual_block))
                        fallback_violations = validate_response(reply, contract) + validate_audio_claims(
                            reply, session.audio_evidence, request=request, tool_evidence=session.tool_evidence)
                        if fallback_violations:
                            raise ResponseConstraintError([v.rule for v in fallback_violations], attempt, context["request_id"])
                        used_fallback = True
                        logger.warning("chat.web_fallback", extra={**context, "retry_count": attempt,
                            "reason_ids": [v.rule for v in violations], "failure_category": "web_grounding"})
                        break
                    if attempt and session.tool_evidence and any(v.rule.startswith("theory_") for v in violations):
                        # Keep computed results when prose remains contradictory.
                        # This fallback is also subject to the user's hard bounds.
                        reply = factual_block + "\n\nI couldn’t produce a consistent explanation; the computed facts above remain available."
                        fallback_violations = validate_response(reply, contract) + validate_audio_claims(
                            reply, session.audio_evidence, request=request, tool_evidence=session.tool_evidence)
                        if fallback_violations:
                            raise ResponseConstraintError([v.rule for v in fallback_violations], attempt, context["request_id"])
                        used_fallback = True
                        logger.warning("chat.theory_fallback", extra={**context, "retry_count": attempt,
                            "reason_ids": [v.rule for v in violations], "failure_category": "explanation_grounding"})
                        break
                    if attempt or not buffered:
                        raise ResponseConstraintError([v.rule for v in violations], attempt, context["request_id"])
                    retry_count = 1
                    retry_reasons = list(dict.fromkeys(v.rule for v in violations))
                    candidate_session = copy.deepcopy(session)
                    candidate_session.response_contract_block += repair_context(explanation if factual_block else reply, violations)
                else:
                    raise ResponseConstraintError(retry_reasons, retry_count, context["request_id"])
            evidence = advisory_evidence(reply, contract)
            if evidence:
                logger.info("chat.advisory", extra={**context, "advisory_evidence": evidence})
            # Explicit cancellation checkpoint before any persistence starts.
            await asyncio.sleep(0)
            yield {"type": "status", "stage": "saving"}
            save_start = time.monotonic()
            quality = ResponseQuality(**{"status": "fallback" if used_fallback else "corrected" if retry_count else "accepted" if rules else "unchecked",
                "retry_count": retry_count, "rule_ids": list(dict.fromkeys(rules)),
                "continuation_count": continuation_count,
                "advisory_ids": list(contract.advisory) + (["viewpoint_pronouns"] if any(evidence.values()) else []), "retry_reason_ids": retry_reasons,
                "buffered": buffered, "request_id": context["request_id"]})
            performance = {"first_text_ms": first_text_ms or elapsed(started), **timings,
                "total_ms": elapsed(started), **generation_metrics,
                **{"correction_" + key: value for key, value in retry_metrics.items()},
                **{'continuation_' + key: value for key, value in continuation_metrics.items()},
                'continuation_count': continuation_count,
                'initial_output_truncated': int(bool(generation_metrics.get('output_truncated'))),
                'output_truncated': int(bool((retry_metrics if retry_count else continuation_metrics
                    if continuation_count else generation_metrics).get('output_truncated')))}
            session.accepted_generation = direct_reply is None and not used_fallback
            session.lyric_workflow_used = bool(contract.creative_context)
            response = await self._finish(request, session, version, reply, provider_name, sources, quality, performance)
            timings["persistence_ms"] = elapsed(save_start)
            mark_timing("entry_to_acceptance")
            if buffered:
                first_text_ms = elapsed(started)
                mark_timing("entry_to_first_delta")
                observe_content(delta_timing, len(response.reply))
                yield {"type": "delta", "text": response.reply}
            elif continuation_count and response.reply.startswith(continuation_prefix):
                suffix = response.reply[len(continuation_prefix):]
                if suffix:
                    mark_timing('entry_to_first_delta')
                    observe_content(delta_timing, len(suffix))
                    yield {'type': 'delta', 'text': suffix}
            response.performance.update(first_text_ms=first_text_ms or elapsed(started),
                persistence_ms=timings["persistence_ms"], total_ms=elapsed(started),
                **content_snapshot(delta_timing), **timing_snapshot())
            outcome = "completed"
            logger.info("chat.completed", extra={**context, "provider": provider_name,
                "performance": response.performance, "retry_count": retry_count, "buffered": buffered})
            yield {"type": "done", "response": response.model_dump(mode="json")}
        except ResponseConstraintError as exc:
            outcome = "constraint_failed"
            logger.warning("chat.constraint_failed", extra={**context, "rule_ids": exc.rule_ids,
                "retry_count": exc.retry_count, "failure_category": "response_constraint",
                "performance": {**timings, **generation_metrics,
                    **{"correction_" + key: value for key, value in retry_metrics.items()},
                    **{'continuation_' + key: value for key, value in continuation_metrics.items()},
                    **content_snapshot(delta_timing), "total_ms": elapsed(started)}})
            raise
        except Exception:
            outcome = "failed"
            raise
        finally:
            diagnostic_log(logger, "chat.dispatch_timing", {**trace_context, "outcome": outcome,
                "performance": content_snapshot(delta_timing)})
            logger.info("chat.stream_end", extra={**context, "outcome": outcome, "duration_ms": elapsed(started)})


def elapsed(started):
    return round((time.monotonic() - started) * 1000, 2)


def request_fingerprint(request):
    # Canonical hash stays server-side; private request content is never logged.
    # The UUID identifies the original task. The accepted response records the
    # final instruction ledger; a transport retry replays that exact response.
    payload = request.model_dump(mode="json", exclude={"client_turn_id", "steerable", "instructions"})
    return hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()


def cited_markers(reply):
    return {f"[{marker}]" for group in re.findall(r"\[([^\[\]\n]{1,100})\]", reply)
            for marker in re.findall(r"\b(?:KB)?[1-9]\d*\b", group)}


async def provider_text(provider, session, message):
    if hasattr(provider, "stream"):
        async for text in provider.stream(session, message):
            yield text
    else:
        yield await provider.complete(session, message)


async def authorized_extra_text(provider, session, message, authorize, *, interval=1):
    """Poll the same pending read; never cancel/restart it just for a timeout.

    Public signed-in beta passes also use this path from their initial read,
    checking live authority/disable during prefill and continuous output. The
    elapsed check is not renewed by individual chunks.
    An actual Stop/auth/version failure closes the owned provider iterator and
    joins its native acknowledgement before the caller can release capacity.
    """
    async with aclosing(drained_provider_text(provider, session, message)) as output:
        pending = None
        try:
            await authorize()
            checked = time.monotonic()
            pending = asyncio.create_task(anext(output))
            while True:
                done, _ = await asyncio.wait({pending}, timeout=interval)
                if time.monotonic() - checked >= interval:
                    await authorize()
                    checked = time.monotonic()
                if not done:
                    continue
                current, pending = pending, None
                try:
                    text = current.result()
                except StopAsyncIteration:
                    return
                yield text
                pending = asyncio.create_task(anext(output))
        finally:
            if pending is not None:
                if not pending.done():
                    pending.cancel()
                try:
                    await settle(pending)
                except (asyncio.CancelledError, StopAsyncIteration):
                    pass
