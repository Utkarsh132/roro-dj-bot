"""Existing authenticated identity protects ephemeral local voice requests."""
import asyncio

from fastapi import APIRouter, Depends, HTTPException, Request
from starlette.datastructures import UploadFile

from app.auth_routes import get_current_auth
from app.config import get_settings
from app.repositories.dependencies import get_repository
from app.services.voice import (VoiceBusy, VoiceInputError, VoiceUnavailable,
                                availability, transcribe_bytes, voice_permit)

router = APIRouter(prefix="/api/v1/voice", tags=["voice"])


def get_voice_repository(auth=Depends(get_current_auth), repository=Depends(get_repository)):
    return repository.scoped(auth)


@router.get("/status")
async def voice_status(request: Request, repository=Depends(get_voice_repository)):
    await request.app.state.admission.consume_rate_async(repository.auth.user_id)
    await asyncio.to_thread(repository.authorize_identity)
    return availability(get_settings())


async def watch_authorization(request, repository):
    while True:
        if await request.is_disconnected():
            raise asyncio.CancelledError()
        await asyncio.to_thread(repository.authorize_identity)
        await asyncio.sleep(1)


async def owned_transcription(request, repository, data, content_type, settings):
    work = asyncio.create_task(transcribe_bytes(data, content_type, settings))
    guard = asyncio.create_task(watch_authorization(request, repository))
    try:
        done, _ = await asyncio.wait({work, guard}, return_when=asyncio.FIRST_COMPLETED)
        if guard in done:
            guard.result()
        result = await work
        await asyncio.to_thread(repository.authorize_identity)
        if await request.is_disconnected():
            raise asyncio.CancelledError()
        return result
    finally:
        for task in (guard, work):
            if not task.done():
                task.cancel()
        # Join cleanup before the outer admission context releases its lease.
        # A repeated request cancellation must not orphan a local STT worker.
        cleanup = asyncio.gather(guard, work, return_exceptions=True)
        while not cleanup.done():
            try:
                await asyncio.shield(cleanup)
            except asyncio.CancelledError:
                continue
        cleanup.result()


@router.post("/transcribe")
async def transcribe_voice(request: Request, repository=Depends(get_voice_repository)):
    settings = get_settings()
    await request.app.state.admission.consume_rate_async(repository.auth.user_id)
    await asyncio.to_thread(repository.authorize_identity)
    if not availability(settings)["available"]:
        raise HTTPException(503, detail="Local voice transcription is unavailable. You can keep typing.")
    if not request.headers.get("content-type", "").lower().startswith("multipart/form-data"):
        raise HTTPException(415, detail="Upload a short audio recording.")
    try:
        async with voice_permit():
            async with request.form(max_files=1, max_fields=0, max_part_size=settings.voice_max_upload_bytes) as form:
                fields = list(form.multi_items())
                if len(fields) != 1 or fields[0][0] != "file" or not isinstance(fields[0][1], UploadFile):
                    raise HTTPException(422, detail="Choose one short audio recording.")
                file = fields[0][1]
                data = await file.read(settings.voice_max_upload_bytes + 1)
                if not data or len(data) > settings.voice_max_upload_bytes:
                    raise HTTPException(413, detail="Voice recording exceeds the allowed size.")
                return await owned_transcription(request, repository, data, file.content_type or "", settings)
    except VoiceBusy:
        raise HTTPException(429, detail="Another local transcription is finishing. Try again shortly.", headers={"Retry-After": "2"}) from None
    except VoiceUnavailable:
        raise HTTPException(503, detail="Local voice transcription is unavailable. You can keep typing.") from None
    except VoiceInputError as exc:
        raise HTTPException(422, detail=str(exc)) from None
