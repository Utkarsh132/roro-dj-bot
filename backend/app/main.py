from contextlib import asynccontextmanager, aclosing
import asyncio
import json
import logging
import httpx
import hashlib
from pathlib import Path
from uuid import UUID
from fastapi import Depends, FastAPI, File, HTTPException, Query, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response, StreamingResponse

from app.config import get_settings
from app.schemas import AudioAnalysisResponse, AudioEvidence, ChatRequest, ChatResponse, InstructionUpdate, TurnCancel
from app.services.audio import analyze_audio_isolated, AudioLimits
from app.db.session import SessionLocal, init_db
from app.repositories.session_repository import SessionRepository
from app.repositories.dependencies import get_repository
from app.services.chat_orchestrator import ChatOrchestrator, request_fingerprint
from app.services.active_turns import ActiveTurnRegistry
from app.services.generation_lifecycle import ProviderDrainError, settle, owned_thread
from app.services.exceptions import ProviderError, SessionConflictError, SessionPersistenceError, ResponseConstraintError, AuthenticationError, AuthenticationVerificationUnavailableError, CopilotAccessError, SessionNotFoundError, RequestVerificationError
from app.services.logging_config import configure_logging
from app.auth_routes import router as auth_router, get_current_auth
from app.voice_routes import router as voice_router
from app.speech_routes import router as speech_router
from app.services.admission import AdmissionController, ReadinessProbe, RequestLimitError
from app.middleware.request_limits import RequestBodyLimitMiddleware
from app.middleware.private_cache import PrivateCacheMiddleware
from app.middleware.request_timing import RequestTimingMiddleware
from app.services.request_timing import timing_stage
from starlette.background import BackgroundTask
from fastapi.responses import JSONResponse
from app.services.exceptions import AudioAnalysisNotFoundError, AudioAnalysisUnavailableError
from app.services.component_registry import component_enabled
from app.services.service_http import ServiceHttpClients

settings = get_settings()
configure_logging(settings.log_level)
APP_DIR = Path(__file__).resolve().parent
CODE_FINGERPRINT = hashlib.sha256(b"".join(
    path.read_bytes() for path in sorted(APP_DIR.rglob("*"))
    if path.is_file() and path.suffix in {".py", ".md", ".json"}
)).hexdigest()[:16]

@asynccontextmanager
async def lifespan(app):
    await asyncio.to_thread(init_db)
    async def warm_model():
        if settings.model_provider != "ollama" or not settings.warm_model_on_start:
            return
        try:
            async with httpx.AsyncClient(timeout=120) as client:
                response = await client.post(f"{settings.ollama_url.rstrip('/')}/api/generate",
                    json={"model": settings.model_name, "keep_alive": "30m", "stream": False})
                response.raise_for_status()
            logging.getLogger(__name__).info("model.warm_ready")
        except (httpx.HTTPError, ValueError):
            logging.getLogger(__name__).warning("model.warm_failed")
    factory = getattr(app.state, "service_http_factory", ServiceHttpClients)
    async with factory() as clients:
        app.state.service_http = clients
        warmup = asyncio.create_task(warm_model())
        try:
            yield
        finally:
            warmup.cancel()
            await asyncio.gather(warmup, return_exceptions=True)
            speech = getattr(app.state, "speech", None)
            if speech is not None:
                await speech.close()
                del app.state.speech
            del app.state.service_http

app = FastAPI(title="roroDJ API", version="0.1.0", lifespan=lifespan)
app.state.admission = AdmissionController(settings, session_factory=SessionLocal)
app.state.readiness = ReadinessProbe(settings)
app.state.active_turns = ActiveTurnRegistry()
app.include_router(auth_router)
app.include_router(voice_router)
app.include_router(speech_router)

def get_private_repository(auth=Depends(get_current_auth), repository=Depends(get_repository)):
    return repository.scoped(auth)

def get_orchestrator(repository=Depends(get_private_repository), http_request: Request = None):
    # Legacy clients share the same upstream generation capacity. Their stream
    # cancellation must also drain before another client can acquire it.
    clients = getattr(http_request.app.state, "service_http", None) if http_request is not None else None
    return ChatOrchestrator(settings, repository, drain_provider=True,
                           mlx_client_scope=clients.mlx if clients is not None else None)

@app.exception_handler(AuthenticationError)
async def auth_error(request, exc):
    detail = "Invalid account name or password" if str(exc).startswith("Invalid account") else "Sign in again to continue"
    return JSONResponse(status_code=401, content={"detail": detail, "code": "auth_required"},
                        headers={"Cache-Control": "no-store", "WWW-Authenticate": "Bearer"})

@app.exception_handler(AuthenticationVerificationUnavailableError)
async def auth_verification_unavailable(request, exc):
    return JSONResponse(status_code=503,
        content={"detail": "Website access could not be verified. Please retry.", "code": "auth_unavailable"},
        headers={"Cache-Control": "no-store", "Retry-After": "2"})

@app.exception_handler(CopilotAccessError)
async def copilot_access_error(request, exc):
    return JSONResponse(status_code=exc.status_code,
        content={"detail": str(exc), "code": exc.code},
        headers={"Cache-Control": "no-store"})

@app.exception_handler(SessionNotFoundError)
async def missing_session(request, exc):
    return JSONResponse(status_code=404, content={"detail": "Session not found", "code": "session_not_found"},
                        headers={"Cache-Control": "no-store"})

@app.exception_handler(AudioAnalysisNotFoundError)
async def missing_audio(request, exc):
    return JSONResponse(status_code=404, content={"detail": "Audio analysis not found", "code": "audio_analysis_not_found"})

@app.exception_handler(AudioAnalysisUnavailableError)
async def unavailable_audio(request, exc):
    return JSONResponse(status_code=410, content={"detail": "Audio analysis unavailable. Analyze again.", "code": "audio_analysis_unavailable"})

@app.exception_handler(RequestVerificationError)
async def verification_error(request, exc):
    return JSONResponse(status_code=403, content={"detail": "Request verification failed", "code": "csrf_failed"},
                        headers={"Cache-Control": "no-store"})

@app.exception_handler(RequestLimitError)
async def limit_error(request, exc):
    return JSONResponse(status_code=exc.status_code, content=exc.public_details(),
                        headers={"Retry-After": str(exc.retry_after), "Cache-Control": "no-store"})

@app.exception_handler(RequestValidationError)
async def invalid_request(request, exc):
    # Default validation payloads can echo a supplied password/body. Public
    # errors deliberately contain neither raw inputs nor internal diagnostics.
    return JSONResponse(status_code=422, content={"detail": "Invalid request", "code": "invalid_request"})

@app.exception_handler(SessionPersistenceError)
async def persistence_error(request, exc):
    from fastapi.responses import JSONResponse
    return JSONResponse(status_code=503, content={"detail": "Session storage unavailable"})

@app.exception_handler(SessionConflictError)
async def conflict_error(request, exc):
    from fastapi.responses import JSONResponse
    return JSONResponse(status_code=409, content={"detail": "Session changed; retry your message"})
app.add_middleware(RequestBodyLimitMiddleware, settings=settings)
app.add_middleware(PrivateCacheMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization", "X-CSRF-Token"],
    expose_headers=["X-Roro-Request-ID"],
)
app.add_middleware(RequestTimingMiddleware)


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok", "provider": settings.model_provider, "model": settings.model_name,
            "run_label": settings.run_label, "code_fingerprint": CODE_FINGERPRINT}

@app.get("/ready")
async def readiness():
    capacity = await app.state.admission.capacity_async()
    if not settings.copilot_enabled:
        # API liveness and website availability are independent from Copilot
        # activation. Do not advertise or probe a disabled inference service.
        return JSONResponse(status_code=503, content={"api_alive": True,
            "provider_reachable": False, "model_ready": False,
            "reason": "copilot_disabled", "capacity": capacity})
    probe = await app.state.readiness.check()
    return JSONResponse(status_code=200 if probe.ready and capacity["available"] else 503,
        content={"api_alive": True, "provider_reachable": probe.reachable,
                 "model_ready": probe.ready, "reason": probe.reason, "capacity": capacity})


@app.get("/api/v1/capabilities")
async def capabilities() -> dict:
    return {
        "roles": ["dj", "singer", "producer", "musician", "general"],
        "available": ["adaptive_chat", "audio_analysis", "microphone_guidance", "browser_equalizer"],
        "conditional": ["prerecorded_transcription"],
        "voice_input_mode": "existing_file",
        "excluded": ["live_microphone_capture"],
        "planned": ["stem_separation", "music_embeddings", "beat_generation", "audio_generation"],
    }


@app.post("/api/v1/chat", response_model=ChatResponse)
async def chat(request: ChatRequest, orchestrator=Depends(get_orchestrator)) -> ChatResponse:
    repository = orchestrator.repository
    if app.state.admission.store is None:
        await app.state.admission.consume_rate_async(repository.auth.user_id)
    with timing_stage("authorization"):
        await asyncio.to_thread(repository.authorize_session, request.session_id, allow_new=True)
    replay = await accepted_chat_replay(request, repository)
    if replay is not None:
        return replay
    if request.audio_analysis_id:
        with timing_stage("audio_preflight"):
            await orchestrator.authorize_audio_reference(request)
    with timing_stage("admission"):
        permit = await acquire_chat_permit(request, repository)
    try:
        async with permit:
            if request.steerable:
                with timing_stage("active_turn"):
                    turn = await prepare_active_turn(request, repository)
                accepted_response = None
                async for event in turn.run(lambda guard: ChatOrchestrator(
                        settings, repository, acceptance_guard=guard, drain_provider=True,
                        mlx_client_scope=getattr(orchestrator, "mlx_client_scope", None))):
                    if event["type"] == "done":
                        accepted_response = ChatResponse.model_validate(event["response"])
                if accepted_response is not None:
                    return accepted_response
                raise ProviderError("Reply ended without acceptance")
            return await orchestrator.handle_chat(request)
    except ProviderDrainError as exc:
        await app.state.admission.quarantine_generation_async()
        raise HTTPException(status_code=503, detail="Model completion could not be verified; a recovery check is required.") from exc
    except ResponseConstraintError as exc:
        from fastapi.responses import JSONResponse
        return JSONResponse(status_code=422, content={"detail": str(exc), **exc.public_details()})
    except ProviderError as exc:
        raise HTTPException(status_code=502, detail="Model provider unavailable") from exc

@app.post("/api/v1/chat/stream")
async def chat_stream(request: ChatRequest, orchestrator=Depends(get_orchestrator)):
    repository = orchestrator.repository
    # This preflight runs before constructing StreamingResponse/HTTP 200. A
    # foreign/unowned ID has the exact same response as a missing private GET.
    if app.state.admission.store is None:
        await app.state.admission.consume_rate_async(repository.auth.user_id)
    with timing_stage("authorization"):
        await asyncio.to_thread(repository.authorize_session, request.session_id, allow_new=True)
    replay = await accepted_chat_replay(request, repository)
    if replay is not None:
        async def replay_events():
            yield json.dumps({"type": "delta", "text": replay.reply}, ensure_ascii=False) + "\n"
            yield json.dumps({"type": "done", "response": replay.model_dump(mode="json")}, ensure_ascii=False) + "\n"
        return StreamingResponse(replay_events(), media_type="application/x-ndjson",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})
    if request.audio_analysis_id:
        with timing_stage("audio_preflight"):
            await orchestrator.authorize_audio_reference(request)
    with timing_stage("admission"):
        permit = await acquire_chat_permit(request, repository)
    try:
        with timing_stage("active_turn"):
            turn = await prepare_active_turn(request, repository) if request.steerable else None
    except BaseException:
        await permit.release_async()
        raise
    async def events():
        try:
            async with permit:
                source = (turn.run(lambda guard: ChatOrchestrator(settings, repository,
                    acceptance_guard=guard, drain_provider=True,
                    mlx_client_scope=getattr(orchestrator, "mlx_client_scope", None))) if turn else orchestrator.stream_chat(request))
                async with aclosing(source):
                    async for event in source:
                        yield json.dumps(event, ensure_ascii=False) + "\n"
        except ProviderDrainError:
            await app.state.admission.quarantine_generation_async()
            yield json.dumps({"type": "error", "code": "generation_recovery_required",
                "message": "The previous model request could not be confirmed complete. A recovery check is required."}) + "\n"
        except ResponseConstraintError as exc:
            yield json.dumps({"type": "error", "message": str(exc), **exc.public_details()}) + "\n"
        except (ProviderError, SessionConflictError, SessionPersistenceError) as exc:
            messages = {ProviderError: "Model provider unavailable", SessionConflictError: "Session changed; retry your message",
                        SessionPersistenceError: "Session storage unavailable"}
            codes = {ProviderError: "provider_unavailable", SessionConflictError: "session_conflict",
                     SessionPersistenceError: "storage_unavailable"}
            yield json.dumps({"type": "error", "message": messages[type(exc)], "code": codes[type(exc)]}) + "\n"
        except AuthenticationError:
            yield json.dumps({"type": "error", "code": "auth_expired", "message": "Sign in again to continue"}) + "\n"
        except CopilotAccessError as exc:
            yield json.dumps({"type": "error", "code": exc.code, "message": str(exc)}) + "\n"
        except AuthenticationVerificationUnavailableError:
            yield json.dumps({"type": "error", "code": "auth_unavailable", "message": "Website access could not be verified. Please retry; your draft is retained."}) + "\n"
        except SessionNotFoundError:
            yield json.dumps({"type": "error", "code": "session_not_found", "message": "Session not found"}) + "\n"
        except AudioAnalysisNotFoundError:
            yield json.dumps({"type": "error", "code": "audio_analysis_not_found", "message": "Audio analysis not found"}) + "\n"
        except AudioAnalysisUnavailableError:
            yield json.dumps({"type": "error", "code": "audio_analysis_unavailable", "message": "Audio analysis unavailable. Analyze again."}) + "\n"
        except RequestLimitError as exc:
            yield json.dumps({"type": "error", "message": str(exc), "code": exc.code,
                "retry_after": exc.retry_after, "status": exc.status_code}) + "\n"
        finally:
            await permit.release_async()
    async def cleanup_unstarted():
        if turn is not None and not turn.running and turn.state == "active":
            await asyncio.to_thread(turn.cancel)
        await permit.release_async()
    return StreamingResponse(events(), media_type="application/x-ndjson",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
                             background=BackgroundTask(cleanup_unstarted))


async def accepted_chat_replay(request, repository):
    """Owned accepted replays do no new compute and consume no durable quota."""
    if app.state.admission.store is None or not request.client_turn_id:
        return None
    accepted = await asyncio.to_thread(repository.get_accepted_turn, request.session_id,
        str(request.client_turn_id), request_fingerprint(request))
    if accepted is None:
        return None
    # Replays consume no inference/daily quota, but still perform private reads
    # and transport work. Keep the shared account burst protection in place.
    await app.state.admission.consume_rate_async(repository.auth.user_id)
    # Revalidate immediately before delivery too: a result accepted under an
    # old session is not permission to serve it after logout/expiry.
    await asyncio.to_thread(repository.authorize_identity)
    response = ChatResponse.model_validate(accepted)
    response.performance["idempotency_replay"] = 1
    return response


async def acquire_chat_permit(request, repository):
    admission = app.state.admission
    if settings.copilot_public_signed_in and admission.store is None:
        raise RequestLimitError(503, "durable_admission_required", "Copilot usage protection is unavailable. Your request is retained.")
    if admission.store is None:
        return admission.acquire(repository.auth.user_id)
    if settings.copilot_public_signed_in and not request.client_turn_id:
        raise RequestLimitError(422, "client_turn_required", "A request ID is required. Your draft is retained.")
    from app.services.durable_admission import request_binding
    key, fingerprint = request_binding(repository.auth.user_id, request.session_id,
        str(request.client_turn_id) if request.client_turn_id else None, request_fingerprint(request))
    return await admission.acquire_chat(repository.auth.user_id, dedupe_key=key, request_fingerprint=fingerprint)


async def prepare_active_turn(request, repository):
    # Hydrate durable acceptance BEFORE exposing a steerable stream. Otherwise
    # an instruction might appear accepted while an older committed response
    # is still being discovered after an API restart/registry TTL expiration.
    def prepare():
        accepted = repository.get_accepted_turn(request.session_id,
            str(request.client_turn_id), request_fingerprint(request))
        return app.state.active_turns.start(request, repository.auth.user_id, accepted_response=accepted)
    task = asyncio.create_task(asyncio.to_thread(prepare))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        try:
            turn = await settle(task)
            await owned_thread(turn.cancel)
        except Exception:
            pass
        raise


async def owned_active_turn(turn_id, session_id, repository):
    await asyncio.to_thread(repository.authorize_session, session_id, allow_new=True)
    try:
        return await asyncio.to_thread(app.state.active_turns.lookup, str(turn_id), repository.auth.user_id, session_id), None
    except SessionNotFoundError:
        accepted = await asyncio.to_thread(repository.find_accepted_turn, session_id, str(turn_id))
        if accepted is None:
            raise
        return None, {"status": "completed", "revision": len(accepted.get("instructions", [])),
                      "instructions": accepted.get("instructions", []), "response": accepted}


@app.post("/api/v1/chat/turns/{turn_id}/instructions")
async def update_chat_turn(turn_id: UUID, update: InstructionUpdate, repository=Depends(get_private_repository)):
    await app.state.admission.consume_rate_async(repository.auth.user_id)
    turn, completed = await owned_active_turn(turn_id, update.session_id, repository)
    if completed is not None:
        return completed
    result = await asyncio.to_thread(turn.add_instruction, update.instruction_id, update.text, update.after_sequence)
    logging.getLogger(__name__).info("chat.instruction_ack", extra={"client_turn_id": str(turn_id),
        "revision": result["revision"], "instruction_count": len(result["instructions"]), "status": result["status"]})
    return result


@app.post("/api/v1/chat/turns/{turn_id}/cancel")
async def cancel_chat_turn(turn_id: UUID, body: TurnCancel, repository=Depends(get_private_repository)):
    # An authenticated owner must be able to stop expensive work even after
    # chat/history exhaust the ordinary burst allowance. This operation is
    # bounded and idempotent; it cannot start or extend generation. Existing
    # identity, CSRF, request-size and conversation/turn ownership checks stay.
    turn, completed = await owned_active_turn(turn_id, body.session_id, repository)
    return completed if completed is not None else await asyncio.to_thread(turn.cancel)

@app.get("/api/v1/sessions")
async def list_sessions(limit: int = Query(20, ge=1, le=50), offset: int = Query(0, ge=0, le=10000),
                        repository=Depends(get_private_repository)):
    await app.state.admission.consume_rate_async(repository.auth.user_id)
    return {"sessions": await asyncio.to_thread(repository.list_sessions, limit, offset)}

@app.get("/api/v1/sessions/{session_id}")
async def get_session(session_id: str, repository=Depends(get_private_repository)) -> dict:
    await app.state.admission.consume_rate_async(repository.auth.user_id)
    session = await asyncio.to_thread(repository.get_session_with_messages, session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found")
    return {"profile": session["profile"], "messages": session["messages"]}

@app.delete("/api/v1/sessions/{session_id}")
async def delete_session(session_id: str, repository=Depends(get_private_repository)) -> dict[str, bool]:
    await app.state.admission.consume_rate_async(repository.auth.user_id)
    return {"deleted": await asyncio.to_thread(repository.delete_session, session_id)}

@app.get("/api/v1/audio/analyses/{analysis_id}", response_model=AudioEvidence)
async def get_audio_analysis(analysis_id: str, repository=Depends(get_private_repository)):
    await app.state.admission.consume_rate_async(repository.auth.user_id)
    return await asyncio.to_thread(repository.resolve_audio_analysis, analysis_id)

@app.delete("/api/v1/audio/analyses/{analysis_id}", status_code=204)
async def revoke_audio_analysis(analysis_id: str, repository=Depends(get_private_repository)):
    await app.state.admission.consume_rate_async(repository.auth.user_id)
    await asyncio.to_thread(repository.revoke_audio_analysis, analysis_id)
    return Response(status_code=204)

@app.post("/api/v1/audio/analyze", response_model=AudioEvidence)
async def analyze_audio(file: UploadFile = File(...), repository=Depends(get_private_repository)) -> AudioEvidence:
    if app.state.admission.store is None:
        await app.state.admission.consume_rate_async(repository.auth.user_id)
    if not component_enabled(settings, "audio.dsp"):
        raise HTTPException(status_code=503, detail="Audio analysis is temporarily unavailable.")
    if not file.content_type or not (
        file.content_type.startswith("audio/") or (file.filename or "").lower().endswith((".wav", ".mp3", ".flac", ".ogg", ".m4a", ".aac"))
    ):
        raise HTTPException(status_code=400, detail="Upload a WAV, FLAC, OGG, MP3 or supported AAC/ALAC M4A file.")
    permit = await app.state.admission.acquire_async(repository.auth.user_id)
    max_bytes = settings.max_upload_mb * 1024 * 1024
    try:
        async with permit:
            data = await file.read(max_bytes + 1)
            if len(data) > max_bytes:
                raise HTTPException(status_code=413, detail=f"File exceeds {settings.max_upload_mb} MB.")
            result = await analyze_audio_isolated(data, file.filename or "audio", AudioLimits.from_settings(settings))
            # An expired/revoked credential must not receive a completed private
            # analysis result even though analysis has no conversation save.
            await asyncio.to_thread(repository.authorize_identity)
            await asyncio.sleep(0)
            # Store complete numeric evidence and a checksum only. Raw upload
            # bytes/decoded samples remain in the bounded temporary worker.
            saved = await asyncio.to_thread(repository.store_audio_analysis, result, hashlib.sha256(data).hexdigest())
            return AudioEvidence.model_validate(saved)
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    finally:
        await permit.release_async()
