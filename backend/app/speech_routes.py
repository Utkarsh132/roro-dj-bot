"""Authenticated speech from committed answers, separate from voice INPUT."""
import asyncio
import time
from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.auth_routes import get_current_auth
from app.repositories.dependencies import get_repository
from app.services.speech import SpeechError, SpeechManager, speech_availability

router = APIRouter(prefix="/api/v1/speech", tags=["speech-output"])
PRIVATE = {"Cache-Control": "private, no-store", "Pragma": "no-cache", "Vary": "Cookie, Authorization"}


class SpeechCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    session_id: str = Field(min_length=1, max_length=100, pattern=r"^[a-zA-Z0-9_-]+$")
    message_id: int | None = Field(default=None, gt=0, strict=True)
    client_turn_id: UUID | None = None
    voice: Literal["female", "male"] = "female"
    request_id: UUID = Field(default_factory=uuid4)

    @model_validator(mode="after")
    def one_saved_answer(self):
        if (self.message_id is None) == (self.client_turn_id is None):
            raise ValueError("Choose one saved answer identifier")
        return self


def get_speech_repository(auth=Depends(get_current_auth), repository=Depends(get_repository)):
    return repository.scoped(auth)


def get_speech_manager(request: Request):
    # Kept lazy for disabled installs and effect-free module imports. No model
    # is loaded until an authorized committed answer requests speech.
    manager = getattr(request.app.state, "speech", None)
    if manager is None:
        from app.main import settings
        manager = request.app.state.speech = SpeechManager(settings)
    return manager


def public_error(exc):
    return JSONResponse(status_code=exc.status_code,
                        content={"detail": "Speech is unavailable. The written answer is still available.", "code": exc.code},
                        headers={**PRIVATE, **({"Retry-After": "2"} if exc.status_code == 429 else {})})


@router.get("/status")
async def status(response: Response, repository=Depends(get_speech_repository), manager=Depends(get_speech_manager)):
    await asyncio.to_thread(repository.authorize_identity)
    try:
        manager._rate(repository.auth.user_id, "read")
    except SpeechError as exc:
        return public_error(exc)
    response.headers.update(PRIVATE)
    return speech_availability(manager.settings)


@router.get("/messages")
async def messages(session_id: str, response: Response, repository=Depends(get_speech_repository), manager=Depends(get_speech_manager)):
    if not session_id or len(session_id) > 100:
        raise HTTPException(422, detail="Invalid conversation")
    try:
        manager._rate(repository.auth.user_id, "read")
        rows = await asyncio.to_thread(repository.speech_message_index, session_id)
    except SpeechError as exc:
        return public_error(exc)
    response.headers.update(PRIVATE)
    return {"messages": rows}


@router.post("/jobs")
async def create(body: SpeechCreate, request: Request, repository=Depends(get_speech_repository), manager=Depends(get_speech_manager)):
    selector = {"message_id": body.message_id} if body.message_id is not None else {"client_turn_id": str(body.client_turn_id)}
    try:
        job = await manager.create(repository, body.session_id, selector, body.voice, str(body.request_id))
        if await request.is_disconnected():
            await manager.cancel_request(repository.auth.user_id, str(body.request_id))
            raise SpeechError("speech_cancelled", 499)
        return JSONResponse(job.manifest(), headers=PRIVATE)
    except SpeechError as exc:
        return public_error(exc)
    except Exception as exc:
        from app.services.speech_text import SpeechPreparationError
        if isinstance(exc, SpeechPreparationError):
            return public_error(SpeechError(exc.code, 422))
        raise


@router.get("/jobs/{job_id}")
async def manifest(job_id: UUID, repository=Depends(get_speech_repository), manager=Depends(get_speech_manager)):
    try:
        manager._rate(repository.auth.user_id, "read")
        job = await manager.checked(str(job_id), repository)
        return JSONResponse(job.manifest(), headers=PRIVATE)
    except SpeechError as exc:
        return public_error(exc)


@router.delete("/jobs/{job_id}")
async def cancel(job_id: UUID, repository=Depends(get_speech_repository), manager=Depends(get_speech_manager)):
    try:
        manager._rate(repository.auth.user_id, "cancel")
        await asyncio.to_thread(repository.authorize_identity)
        job = manager.owned(str(job_id), repository.auth.user_id)
        await manager.cancel(job)
        return JSONResponse(job.manifest(), headers=PRIVATE)
    except SpeechError as exc:
        return public_error(exc)


@router.delete("/requests/{request_id}")
async def cancel_request(request_id: UUID, repository=Depends(get_speech_repository), manager=Depends(get_speech_manager)):
    try:
        manager._rate(repository.auth.user_id, "cancel")
        await asyncio.to_thread(repository.authorize_identity)
        await manager.cancel_request(repository.auth.user_id, str(request_id))
        return JSONResponse({"status": "cancelled"}, headers=PRIVATE)
    except SpeechError as exc:
        return public_error(exc)


@router.get("/jobs/{job_id}/chunks/{index}")
async def audio(job_id: UUID, index: int, request: Request,
                repository=Depends(get_speech_repository), manager=Depends(get_speech_manager)):
    try:
        manager._rate(repository.auth.user_id, "read")
        job = await manager.checked(str(job_id), repository)
        if job.state not in {"synthesizing", "ready"} or index < 0 or index >= len(job.chunks):
            raise SpeechError("speech_audio_not_ready", 409)
        data = job.chunks[index][0]
        async def deliver():
            verified = time.monotonic()
            try:
                for offset in range(0, len(data), 65536):
                    if await request.is_disconnected() or job.state not in {"synthesizing", "ready"}:
                        return
                    if time.monotonic() - verified >= .5:
                        await manager.checked(str(job_id), repository)
                        verified = time.monotonic()
                    yield data[offset:offset + 65536]
                    await asyncio.sleep(0)
            except BaseException:
                await manager.cancel(job)
                raise
        return StreamingResponse(deliver(), media_type="audio/wav",
            headers={**PRIVATE, "Content-Length": str(len(data)), "Content-Disposition": 'inline; filename="roro-speech.wav"',
                     "X-Content-Type-Options": "nosniff"})
    except SpeechError as exc:
        return public_error(exc)
