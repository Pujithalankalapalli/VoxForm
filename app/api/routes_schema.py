"""
Voice-to-Schema and Form Update endpoints.

POST /api/voice-to-schema   — audio → STT → LLM → JSON form schema
POST /api/form/update-by-voice — audio + current schema → updated schema
GET  /api/templates         — list available templates
GET  /api/templates/{id}    — get a specific template
"""

import base64
import json
import logging
import re

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from pydantic import BaseModel

from app.services.groq_service import _chat, _extract_json
from app.services.template_service import get_template, list_templates
from app.services.whisper_service import WhisperServiceError, transcribe_audio

router = APIRouter()
logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Schema generation prompt
# ---------------------------------------------------------------------------

_SCHEMA_SYSTEM = """You are a form schema generator. Given a user's spoken description of a form, generate a complete JSON form schema.

Return ONLY a JSON object with this exact structure:
{
  "form_name": "Descriptive form title",
  "fields": [
    {
      "id": "snake_case_unique_id",
      "label": "Human readable label",
      "type": "text|email|tel|number|date|select|radio|checkbox|textarea",
      "required": true|false,
      "options": ["option1", "option2"] or null,
      "prompt": "Natural question to ask the user for this field",
      "validation": {
        "min": null,
        "max": null,
        "pattern": null,
        "min_length": null,
        "max_length": null
      }
    }
  ]
}

TYPE ASSIGNMENT RULES (follow strictly):
- "name", "full name", "first name", "last name" → type: "text"
- "email", "email address", "e-mail" → type: "email"
- "phone", "mobile", "contact number", "phone number" → type: "tel"
- "age", "count", "quantity", "number of", "years" → type: "number"
- "date", "birthday", "dob", "date of birth" → type: "date"
- "gender", "sex", "yes/no", "agree/disagree", any field with 2-5 fixed choices → type: "radio"
- "country", "city", "department", "category", any field with 5+ choices → type: "select"
- "skills", "interests", "hobbies", any multi-select field → type: "checkbox"
- "message", "description", "feedback", "comments", "bio" → type: "textarea"

VALIDATION RULES (follow strictly):
- "age above 18" or "minimum age 18" → validation: {"min": 18}
- "age below 60" or "maximum age 60" → validation: {"max": 60}
- "between 18 and 60" → validation: {"min": 18, "max": 60}
- "email" field → validation: {"pattern": "email"}
- "phone" field → validation: {"pattern": "tel", "min_length": 10, "max_length": 15}
- "required" mentioned → required: true
- name fields → validation: {"min_length": 2, "max_length": 100}

OPTIONS RULES:
- "gender male female" or "gender: male, female, other" → type: "radio", options: ["Male", "Female", "Other"]
- "yes or no" → type: "radio", options: ["Yes", "No"]
- "rating 1 to 5" or "rate excellent to poor" → type: "radio", options: ["Excellent", "Very Good", "Good", "Fair", "Poor"]
- Always capitalize option values

EXAMPLES:
Input: "create a form with name, email, age above 18, and gender male or female"
Output:
{
  "form_name": "Registration Form",
  "fields": [
    {"id": "name", "label": "Full Name", "type": "text", "required": true, "options": null, "prompt": "What is your full name?", "validation": {"min_length": 2, "max_length": 100}},
    {"id": "email", "label": "Email Address", "type": "email", "required": true, "options": null, "prompt": "What is your email address?", "validation": {"pattern": "email"}},
    {"id": "age", "label": "Age", "type": "number", "required": true, "options": null, "prompt": "What is your age?", "validation": {"min": 18}},
    {"id": "gender", "label": "Gender", "type": "radio", "required": false, "options": ["Male", "Female", "Other"], "prompt": "What is your gender?", "validation": {}}
  ]
}

Return ONLY valid JSON. No explanation, no markdown."""

_UPDATE_SYSTEM = """You are a form schema editor. Given a current form schema and a voice command,
return the UPDATED schema.

Commands you must handle:
- "add [field]" → add a new field
- "remove [field]" / "delete [field]" → remove field by label match
- "make [field] required" → set required=true
- "make [field] optional" → set required=false
- "change [field] type to [type]" → update field type
- "add options [opt1, opt2] to [field]" → set options array

Return the complete updated schema as JSON (same structure as input).
Return ONLY valid JSON, no explanation."""


def _decode_audio(raw_bytes: bytes) -> bytes:
    """Decode base64-encoded audio if needed."""
    _b64_chars = set(b'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=\r\n ')
    sample = raw_bytes[:128]
    if sample and all(c in _b64_chars for c in sample):
        try:
            cleaned = raw_bytes.replace(b'\r', b'').replace(b'\n', b'').replace(b' ', b'')
            decoded = base64.b64decode(cleaned)
            if len(decoded) > 500:
                return decoded
        except Exception:
            pass
    return raw_bytes


def _normalize_schema(schema: dict) -> dict:
    """
    Ensure schema has correct structure and all required field keys.
    Handles LLM returning 'title' instead of 'form_name', missing validation, etc.
    """
    # Normalize top-level key: title → form_name
    if "title" in schema and "form_name" not in schema:
        schema["form_name"] = schema.pop("title")
    if "form_name" not in schema:
        schema["form_name"] = "Form"

    fields = schema.get("fields", [])
    normalized = []
    seen_ids = set()

    for i, f in enumerate(fields):
        if not isinstance(f, dict):
            continue

        # Normalize id
        fid = f.get("id") or f.get("name") or f.get("label", f"field_{i}").lower().replace(" ", "_")
        fid = re.sub(r"[^a-z0-9_]", "_", fid.lower())
        # Deduplicate ids
        base_id = fid
        counter = 1
        while fid in seen_ids:
            fid = f"{base_id}_{counter}"
            counter += 1
        seen_ids.add(fid)

        # Normalize type
        raw_type = (f.get("type") or "text").lower()
        valid_types = {"text", "email", "tel", "number", "date", "select", "radio", "checkbox", "textarea"}
        ftype = raw_type if raw_type in valid_types else "text"

        # Normalize label — use voice_prompt key if label missing
        label = f.get("label") or f.get("name") or fid.replace("_", " ").title()

        # Normalize prompt — accept voice_prompt or prompt
        prompt = f.get("prompt") or f.get("voice_prompt") or f"What is your {label.lower()}?"

        # Normalize options
        options = f.get("options")
        if options is not None and not isinstance(options, list):
            options = None
        if ftype in ("radio", "select", "checkbox") and not options:
            options = []  # LLM forgot options — return empty so caller knows

        # Normalize validation
        val = f.get("validation") or {}
        if not isinstance(val, dict):
            val = {}
        # Ensure all keys present
        normalized_val = {
            "min": val.get("min"),
            "max": val.get("max"),
            "min_length": val.get("min_length"),
            "max_length": val.get("max_length"),
            "pattern": val.get("pattern"),
        }
        # Strip all-None validation to keep response clean
        if all(v is None for v in normalized_val.values()):
            normalized_val = {}

        normalized.append({
            "id": fid,
            "label": label,
            "type": ftype,
            "required": bool(f.get("required", False)),
            "options": options,
            "prompt": prompt,
            "validation": normalized_val,
        })

    schema["fields"] = normalized
    return schema


def _fallback_schema_from_transcript(transcript: str) -> dict:
    text = transcript.lower()

    form_name = "Generated Form"
    if "contact" in text:
        form_name = "Contact Form"
    elif "registration" in text or "register" in text:
        form_name = "Registration Form"
    elif "feedback" in text:
        form_name = "Feedback Form"
    elif "survey" in text:
        form_name = "Survey Form"

    fields: list[dict] = []

    def add_field(fid: str, label: str, ftype: str, required: bool = False, options=None, validation=None):
        fields.append({
            "id": fid,
            "label": label,
            "type": ftype,
            "required": required,
            "options": options,
            "prompt": f"What is your {label.lower()}?",
            "validation": validation or {},
        })

    if "name" in text:
        add_field("name", "Full Name", "text", required=("required" in text), validation={"min_length": 2, "max_length": 100})
    if "email" in text:
        add_field("email", "Email Address", "email", required=("required" in text), validation={"pattern": "email"})
    if "phone" in text or "mobile" in text:
        add_field("phone", "Phone Number", "tel", required=("required" in text), validation={"pattern": "tel", "min_length": 10, "max_length": 15})

    age_min = None
    min_match = re.search(r"(?:above|over|minimum|min)\s+(\d+)", text)
    if min_match:
        age_min = int(min_match.group(1))
    if "age" in text:
        validation = {"min": age_min} if age_min is not None else {}
        add_field("age", "Age", "number", required=("required" in text), validation=validation)

    if "gender" in text:
        options = ["Male", "Female", "Other"]
        if "male" in text and "female" in text and "other" not in text:
            options = ["Male", "Female"]
        add_field("gender", "Gender", "radio", required=False, options=options)

    if "comment" in text or "feedback" in text or "description" in text or "message" in text:
        add_field("comments", "Comments", "textarea", required=False)

    if not fields:
        add_field("name", "Full Name", "text", required=True, validation={"min_length": 2, "max_length": 100})
        add_field("email", "Email Address", "email", required=True, validation={"pattern": "email"})

    return {"form_name": form_name, "fields": fields}


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@router.get("/api/templates")
async def get_templates():
    """List all available form templates."""
    return {"templates": list_templates()}


@router.get("/api/templates/{template_id}")
async def get_template_by_id(template_id: str):
    """Get a specific template by id."""
    tmpl = get_template(template_id)
    if not tmpl:
        raise HTTPException(status_code=404, detail=f"Template '{template_id}' not found")
    return tmpl


@router.post("/api/voice-to-schema")
async def voice_to_schema(
    audio_stream: UploadFile = File(default=None),
    transcript: str = Form(default=""),
    form_id: str = Form(default="new"),
):
    """
    Convert a voice description OR plain text into a form schema.

    Accepts either:
      - audio_stream (multipart audio file) → runs Whisper STT first
      - transcript (text string) → skips STT, goes straight to LLM

    Returns:
      {
        "transcript": "...",
        "schema": {
          "form_name": "...",
          "fields": [{id, label, type, required, options, prompt, validation}]
        }
      }
    """
    # Step 1: get transcript from audio or use provided text
    if audio_stream and audio_stream.filename:
        raw_bytes = await audio_stream.read()
        audio_bytes = _decode_audio(raw_bytes)
        try:
            transcript = transcribe_audio(audio_bytes, filename=audio_stream.filename or "audio.webm")
            logger.info("voice-to-schema STT transcript: %s", transcript)
        except WhisperServiceError as exc:
            raise HTTPException(status_code=422, detail=f"Could not transcribe audio: {exc}") from exc

    if not transcript or not transcript.strip():
        raise HTTPException(status_code=422, detail="Provide either audio_stream or a non-empty transcript.")

    # Step 2: LLM schema generation
    try:
        raw = _chat(_SCHEMA_SYSTEM, f'User description: "{transcript.strip()}"', temperature=0.1)
        schema = _extract_json(raw)
    except Exception as exc:
        logger.warning("voice-to-schema LLM failed, using fallback parser: %s", exc)
        schema = _fallback_schema_from_transcript(transcript.strip())

    # Step 3: Normalize and validate schema structure
    schema = _normalize_schema(schema)
    logger.info("Generated schema '%s' with %d fields", schema.get("form_name"), len(schema.get("fields", [])))

    return {"transcript": transcript.strip(), "schema": schema}


class UpdateByVoiceRequest(BaseModel):
    transcript: str
    current_schema: dict


@router.post("/api/form/update-by-voice")
async def update_form_by_voice(request: UpdateByVoiceRequest):
    """
    Update an existing form schema using a voice command (already transcribed).
    Commands: "add phone number", "remove email", "make age required"
    """
    if not request.transcript.strip():
        raise HTTPException(status_code=422, detail="transcript is empty")

    payload = {
        "command": request.transcript,
        "current_schema": request.current_schema,
    }

    try:
        raw = _chat(
            _UPDATE_SYSTEM,
            json.dumps(payload, ensure_ascii=False),
            temperature=0.0,
        )
        updated = _extract_json(raw)
        logger.info("Schema updated via voice: '%s'", request.transcript)
        return {"transcript": request.transcript, "schema": updated}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Schema update failed: {exc}") from exc


@router.post("/api/voice-to-value")
async def voice_to_value(
    audio_stream: UploadFile = File(...),
    field_label: str = Form(default=""),
    field_type: str = Form(default="text"),
    field_options: str = Form(default=""),
    mode: str = Form(default="fill"),  # "fill" or "create"
):
    """
    Transcribe audio and detect intent (for create mode) or extract value (for fill mode).
    Returns: {transcript, intent, params} for create mode
             {transcript, value, confidence} for fill mode
    """
    raw_bytes = await audio_stream.read()
    audio_bytes = _decode_audio(raw_bytes)

    try:
        transcript = transcribe_audio(
            audio_bytes,
            filename=audio_stream.filename or "audio.webm",
            field_type=field_type,
            field_label=field_label,
        )
    except WhisperServiceError as exc:
        return {"transcript": "", "intent": "fill_value", "params": {"value": ""}}

    if mode == "create":
        from app.services.intent_service import detect_intent
        intent_result = detect_intent(transcript)
        return {"transcript": transcript, **intent_result}

    # fill mode — use existing entity mapping
    from app.services.groq_service import map_entity_groq
    options = None
    if field_options:
        try:
            options = json.loads(field_options)
        except Exception:
            pass

    mapping = map_entity_groq(transcript, field_label, field_type, options)
    return {
        "transcript": transcript,
        "intent": "fill_value",
        "params": {"value": mapping.mapped_value},
        "confidence": mapping.confidence,
    }
