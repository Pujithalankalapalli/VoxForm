"""
Intent Detection Service

Parses voice commands into structured intents for form creation/editing.

Supported intents:
  select_template  - "select contact form", "use feedback template"
  add_field        - "add phone number", "add a dropdown for country"
  remove_field     - "remove email", "delete the phone field"
  update_field     - "make name required", "change age to number type"
  fill_value       - "my name is John" (during fill mode)
  submit_form      - "submit", "done", "finish"
  next_field       - "next", "skip"
  prev_field       - "go back", "previous"
"""

import json
import logging
import re

from app.services.groq_service import _chat, _extract_json

logger = logging.getLogger(__name__)

_INTENT_SYSTEM = """You are a voice command parser for a form builder application.
Parse the user's spoken command and return a JSON object with:
  - intent: one of [select_template, add_field, remove_field, update_field, fill_value, submit_form, next_field, prev_field]
  - params: object with relevant parameters

Rules:
- select_template: params = {template: "contact|feedback|job_application|survey"}
- add_field: params = {label: string, type: "text|email|tel|number|date|select|radio|checkbox|textarea", required: bool, options: array|null}
- remove_field: params = {label: string}
- update_field: params = {label: string, changes: {required?: bool, type?: string, options?: array}}
- fill_value: params = {value: string}
- submit_form: params = {}
- next_field: params = {}
- prev_field: params = {}

Examples:
"select contact form" → {"intent": "select_template", "params": {"template": "contact"}}
"add phone number field" → {"intent": "add_field", "params": {"label": "Phone Number", "type": "tel", "required": false, "options": null}}
"add a dropdown for country with options India, USA, UK" → {"intent": "add_field", "params": {"label": "Country", "type": "select", "required": false, "options": ["India", "USA", "UK"]}}
"remove email" → {"intent": "remove_field", "params": {"label": "email"}}
"make name required" → {"intent": "update_field", "params": {"label": "name", "changes": {"required": true}}}
"submit" → {"intent": "submit_form", "params": {}}
"next" → {"intent": "next_field", "params": {}}

Return ONLY valid JSON."""


def detect_intent(transcript: str) -> dict:
    """Parse a voice transcript into a structured intent."""
    transcript = transcript.strip()
    if not transcript:
        return {"intent": "fill_value", "params": {"value": ""}}

    # Fast path: simple keyword matching for common commands
    lower = transcript.lower()
    if lower in ("submit", "done", "finish", "submit form", "submit the form"):
        return {"intent": "submit_form", "params": {}}
    if lower in ("next", "skip", "next field", "continue"):
        return {"intent": "next_field", "params": {}}
    if lower in ("back", "previous", "go back", "prev"):
        return {"intent": "prev_field", "params": {}}

    # LLM-based intent detection
    try:
        raw = _chat(_INTENT_SYSTEM, f'Command: "{transcript}"', temperature=0.0)
        result = _extract_json(raw)
        logger.info("Intent detected: %s", result)
        return result
    except Exception as exc:
        logger.warning("Intent detection failed: %s — defaulting to fill_value", exc)
        return {"intent": "fill_value", "params": {"value": transcript}}
