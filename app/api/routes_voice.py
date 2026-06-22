"""
POST /api/voice-input

Accepts multipart form data: audio_stream, form_id, field_id, field_label,
field_type, and optional field_options (JSON array string).

Pipeline: Whisper STT → Groq entity mapping → validation → response.

Requirements: 3.1, 3.2, 3.3, 3.4, 4.1, 4.5
"""

import base64
import json
import logging
import re

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from app.schemas.voice_schema import VoiceInputResponse
from app.services.groq_service import map_entity_groq
from app.services.validation_service import validate_field
from app.services.whisper_service import WhisperServiceError, transcribe_audio

router = APIRouter()
logger = logging.getLogger(__name__)

# Common question-echo phrases that Whisper picks up from TTS playback.
# If the entire transcript matches one of these patterns, it's not a real answer.
_ECHO_PATTERNS = [
    re.compile(r"^(please\s+)?(say|tell\s+me|enter|provide|type|speak|state)\s+(your\s+)?", re.I),
    re.compile(r"^what\s+is\s+(your\s+)?", re.I),
    re.compile(r"^(your\s+)?(full\s+)?name(\s+is)?$", re.I),
    re.compile(r"^(your\s+)?(email|e-mail)(\s+address)?(\s+is)?$", re.I),
    re.compile(r"^(your\s+)?(phone|mobile|contact)(\s+number)?(\s+is)?$", re.I),
    re.compile(r"^question\s+\d+\s+of\s+\d+", re.I),
    re.compile(r"^(please\s+)?repeat\s+your\s+answer", re.I),
    re.compile(r"^(i\s+could\s+not|could\s+not)\s+catch", re.I),
]


def _is_echo_transcript(transcript: str, field_label: str) -> bool:
    """
    Return True if the transcript looks like the TTS question being echoed back,
    not a real user answer. Be conservative — only reject clear question phrases.
    """
    t = transcript.strip().lower()
    if not t:
        return False

    label_lower = (field_label or "").strip().lower()

    # Reject ONLY if transcript is exactly the field label with nothing else
    # e.g. transcript = "full name" when label = "Full Name"
    if label_lower and t == label_lower:
        return True

    # Reject if transcript is "your <label>" with nothing else
    if label_lower and t == f"your {label_lower}":
        return True

    # Match known question-echo patterns — only full-phrase matches at start
    for pattern in _ECHO_PATTERNS:
        if pattern.match(t):  # use match (anchored at start) not search
            # Only reject if the transcript is SHORT (< 6 words) — a real answer
            # could start with "please" or "what" if the user is being verbose
            word_count = len(t.split())
            if word_count <= 5:
                return True

    return False


def _build_clarification_prompt(field_label: str, validation_error: str | None = None) -> str:
    label = (field_label or "this field").strip() or "this field"
    if validation_error:
        return f"{validation_error} Please repeat your answer for {label}."
    return f"I could not catch a valid answer. Please repeat your answer for {label}."


@router.post("/api/voice-input", response_model=VoiceInputResponse)
async def voice_input(
    audio_stream: UploadFile = File(..., description="Audio file (webm/wav)"),
    form_id: str = Form(...),
    field_id: str = Form(...),
    field_label: str = Form(default="", description="Human-readable field label"),
    field_type: str = Form(default="text", description="Field type: text/email/number/date/select/radio/checkbox"),
    field_options: str = Form(default="", description="JSON array of options for select/radio/checkbox"),
    field_validation: str = Form(default="", description="JSON validation rules object"),
) -> VoiceInputResponse:
    """
    Transcribe audio via Whisper, extract value via Groq, validate, and return result.
    """
    logger.info("voice-input received: form_id=%s field_id=%s field_type=%s", form_id, field_id, field_type)

    raw_bytes = await audio_stream.read()
    logger.info("Received %d raw bytes (content_type=%s)", len(raw_bytes), audio_stream.content_type)

    # The background proxy encodes audio as base64 text inside the multipart body.
    # Detect base64: raw webm/ogg starts with binary magic bytes (0x1a, 0x45, etc.)
    # Base64 text is all printable ASCII. Check first 128 bytes.
    audio_bytes = raw_bytes
    _b64_chars = set(b'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=\r\n ')
    sample = raw_bytes[:128]
    if sample and all(c in _b64_chars for c in sample):
        try:
            # Strip whitespace before decoding (base64 lines may have \r\n)
            cleaned = raw_bytes.replace(b'\r', b'').replace(b'\n', b'').replace(b' ', b'')
            decoded = base64.b64decode(cleaned)
            # Decoded audio should be at least 1KB and smaller than the base64 (ratio ~0.75)
            if len(decoded) > 500:
                audio_bytes = decoded
                logger.info("Decoded base64 audio: %d bytes (from %d base64 bytes)", len(audio_bytes), len(raw_bytes))
        except Exception as e:
            logger.debug("base64 decode attempt failed: %s — using raw bytes", e)

    # Step 1 – Whisper STT with field context for better accuracy
    try:
        transcript = transcribe_audio(
            audio_bytes, 
            filename=audio_stream.filename or "audio.webm",
            field_type=field_type,
            field_label=field_label
        )
        logger.info("Transcript: %s", transcript)
        
        # Filter out question echo - if transcript starts with the field label, remove it
        if field_label and transcript.lower().startswith(field_label.lower()):
            transcript = transcript[len(field_label):].strip()
            # Remove common question words that might follow
            for prefix in ["?", ":", ".", "is", "are", "what", "which", "please"]:
                if transcript.lower().startswith(prefix):
                    transcript = transcript[len(prefix):].strip()
            logger.info("Filtered transcript (removed question echo): %s", transcript)

        # Detect full echo — transcript IS the question, not an answer
        if _is_echo_transcript(transcript, field_label):
            logger.warning("Transcript looks like a TTS echo, not a real answer: %r", transcript)
            return VoiceInputResponse(
                transcript=transcript,
                mapped_value="",
                confidence=0.0,
                clarification_prompt=_build_clarification_prompt(field_label),
            )
            
    except WhisperServiceError as exc:
        # Empty transcript — don't 422, return empty so frontend can re-ask gracefully
        logger.warning("Whisper returned empty transcript: %s", exc)
        return VoiceInputResponse(
            transcript="",
            mapped_value="",
            confidence=0.0,
            clarification_prompt=_build_clarification_prompt(field_label),
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Speech service error: {exc}") from exc

    # Parse options if provided
    options: list[str] | None = None
    if field_options:
        try:
            options = json.loads(field_options)
        except json.JSONDecodeError:
            options = None

    validation_rules: dict | None = None
    if field_validation:
        try:
            parsed = json.loads(field_validation)
            validation_rules = parsed if isinstance(parsed, dict) else None
        except json.JSONDecodeError:
            validation_rules = None

    # Step 2 – Groq entity mapping (Role 2)
    # For textarea, use the full transcript directly — no extraction needed
    if field_type == "textarea":
        return VoiceInputResponse(
            transcript=transcript,
            mapped_value=transcript,
            confidence=1.0,
        )

    try:
        mapping = map_entity_groq(
            transcript=transcript,
            field_label=field_label or field_id,
            field_type=field_type,
            options=options,
        )
        logger.info("Mapped value: %s (confidence=%.2f)", mapping.mapped_value, mapping.confidence)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Entity mapping error: {exc}") from exc

    # Step 3 – Validation
    validation_result = validate_field(
        mapping.mapped_value, 
        field_type,
        field_label=field_label,
        options=options,
        rules=validation_rules,
    )
    if not validation_result.valid:
        # Return validation error with low confidence so frontend can re-prompt
        logger.warning("Validation failed: %s", validation_result.error)
        return VoiceInputResponse(
            transcript=transcript,
            mapped_value="",
            confidence=0.0,
            validation_error=validation_result.error,
            clarification_prompt=_build_clarification_prompt(field_label, validation_result.error),
        )

    return VoiceInputResponse(
        transcript=transcript,
        mapped_value=mapping.mapped_value,
        confidence=mapping.confidence,
        clarification_prompt=None,
    )
