"""
POST /api/voice-bulk

Single-utterance bulk form fill:
  1. Transcribe the audio (Whisper)
  2. Extract ALL field values from the transcript in one LLM call
  3. Validate each extracted value
  4. Return {selector: value, validation_errors: {...}, transcript, missing_required: [...]}
"""

import base64
import json
import logging

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from pydantic import BaseModel

from app.services.groq_service import map_all_fields_groq
from app.services.validation_service import validate_field
from app.services.whisper_service import WhisperServiceError, transcribe_audio

router = APIRouter()
logger = logging.getLogger(__name__)


class BulkVoiceResponse(BaseModel):
    transcript: str
    values: dict          # {selector: value_or_null}
    validation_errors: dict  # {selector: error_message}
    missing_required: list[str]  # selectors of required fields with no value
    clarification_messages: dict[str, str] = {}  # {selector: standardized re-ask prompt}


@router.post("/api/voice-bulk", response_model=BulkVoiceResponse)
async def voice_bulk(
    audio_stream: UploadFile = File(...),
    form_id: str = Form(...),
    fields_json: str = Form(..., description="JSON array of field schemas"),
) -> BulkVoiceResponse:
    """
    Transcribe one audio clip and extract values for ALL fields at once.
    """
    logger.info("voice-bulk received: form_id=%s", form_id)

    def clarification_for(field_label: str, validation_error: str | None = None) -> str:
        label = (field_label or "this field").strip() or "this field"
        if validation_error:
            return f"{validation_error} Please repeat your answer for {label}."
        return f"I could not catch a valid answer. Please repeat your answer for {label}."

    raw_bytes = await audio_stream.read()
    logger.info("Received %d raw bytes", len(raw_bytes))

    # Base64 decode if needed (background proxy encodes audio as base64)
    audio_bytes = raw_bytes
    _b64_chars = set(b'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=\r\n ')
    sample = raw_bytes[:128]
    if sample and all(c in _b64_chars for c in sample):
        try:
            cleaned = raw_bytes.replace(b'\r', b'').replace(b'\n', b'').replace(b' ', b'')
            decoded = base64.b64decode(cleaned)
            if len(decoded) > 500:
                audio_bytes = decoded
                logger.info("Decoded base64: %d bytes", len(audio_bytes))
        except Exception as e:
            logger.debug("base64 decode failed: %s", e)

    # Parse field schemas
    try:
        fields = json.loads(fields_json)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=422, detail=f"Invalid fields_json: {exc}") from exc

    # Step 1 — Whisper STT (no field-specific prompt for bulk mode)
    try:
        transcript = transcribe_audio(
            audio_bytes,
            filename=audio_stream.filename or "audio.webm",
            field_type="text",
            field_label="",
        )
        logger.info("Bulk transcript: %s", transcript)
    except WhisperServiceError as exc:
        logger.warning("Whisper empty: %s", exc)
        return BulkVoiceResponse(
            transcript="",
            values={f.get("selector", ""): None for f in fields},
            validation_errors={},
            missing_required=[f.get("selector", "") for f in fields],
            clarification_messages={
                f.get("selector", ""): clarification_for(str(f.get("label") or ""))
                for f in fields
                if f.get("selector")
            },
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"STT error: {exc}") from exc

    # Step 2 — Bulk entity mapping (one LLM call for all fields)
    values = map_all_fields_groq(transcript, fields)

    # Step 3 — Validate each extracted value
    validation_errors = {}
    missing_required = []
    clarification_messages: dict[str, str] = {}

    for field in fields:
        sel = field.get("selector", "")
        val = values.get(sel)
        ftype = field.get("type", "text")
        label = field.get("label", "")
        options = field.get("options")
        rules = field.get("validation") if isinstance(field.get("validation"), dict) else None

        if not val:
            missing_required.append(sel)
            clarification_messages[sel] = clarification_for(label)
            continue

        result = validate_field(val, ftype, field_label=label, options=options, rules=rules)
        if not result.valid:
            validation_errors[sel] = result.error
            values[sel] = None  # clear invalid value
            missing_required.append(sel)
            clarification_messages[sel] = clarification_for(label, result.error)

    logger.info("Bulk result: %d filled, %d missing, %d errors",
                len(fields) - len(missing_required), len(missing_required), len(validation_errors))

    return BulkVoiceResponse(
        transcript=transcript,
        values=values,
        validation_errors=validation_errors,
        missing_required=missing_required,
        clarification_messages=clarification_messages,
    )
