"""
Mapping Service (Groq Llama)
  Role 1: Form Understanding  - DOM snapshot to structured field schema
  Role 2: Entity Mapping      - transcript + field metadata to extracted value

STT is handled separately by whisper_service.py (Groq Whisper).
LLM mapping is handled here via Groq Llama — no daily quota cap on free tier.
"""

import json
import logging
import re
from dataclasses import dataclass
from datetime import date

from groq import Groq

from app.config import settings

logger = logging.getLogger(__name__)

_client = None

_GFORM_ENTRY = re.compile(r"^entry\.\d+")
_NUMERIC_ONLY = re.compile(r"^\d+$")

_GROQ_MODEL = "llama-3.3-70b-versatile"

_MONTHS = {
    "january": 1, "jan": 1,
    "february": 2, "feb": 2,
    "march": 3, "mar": 3,
    "april": 4, "apr": 4,
    "may": 5,
    "june": 6, "jun": 6,
    "july": 7, "jul": 7,
    "august": 8, "aug": 8,
    "september": 9, "sep": 9, "sept": 9,
    "october": 10, "oct": 10,
    "november": 11, "nov": 11,
    "december": 12, "dec": 12,
}


def _get_client():
    global _client
    if _client is None:
        _client = Groq(api_key=settings.groq_api_key)
    return _client


def _chat(system: str, user: str, temperature: float = 0.1, model: str = None) -> str:
    """
    Send a system + user prompt to Groq Llama and return the text response.
    The `model` param is accepted for compatibility — defaults to _GROQ_MODEL.
    """
    try:
        client = _get_client()
        resp = client.chat.completions.create(
            model=model or _GROQ_MODEL,
            messages=[
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            temperature=temperature,
            max_tokens=1024,
        )
        return resp.choices[0].message.content.strip()
    except Exception as exc:
        logger.error("Groq LLM API error: %s", exc)
        raise


def _extract_json(text: str):
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    match = re.search(r"```(?:json)?\s*([\s\S]+?)\s*```", text)
    if match:
        return json.loads(match.group(1))
    for start_char, end_char in [('{', '}'), ('[', ']')]:
        idx = text.find(start_char)
        if idx != -1:
            depth = 0
            for i, ch in enumerate(text[idx:], idx):
                if ch == start_char:
                    depth += 1
                elif ch == end_char:
                    depth -= 1
                    if depth == 0:
                        return json.loads(text[idx:i + 1])
    raise ValueError(f"No JSON found in LLM response: {text[:200]}")


def _normalize_email_like(value: str) -> str:
    """
    Convert spoken-style email text into a valid email-like string.
    Example: "john dot doe at gmail dot com" -> "john.doe@gmail.com"
    """
    v = (value or "").strip().lower()
    if not v:
        return ""

    replacements = {
        " at ": "@",
        "(at)": "@",
        "[at]": "@",
        " underscore ": "_",
        " under score ": "_",
        " dash ": "-",
        " hyphen ": "-",
        " plus ": "+",
        " dot ": ".",
        " point ": ".",
    }
    for k, repl in replacements.items():
        v = v.replace(k, repl)

    v = re.sub(r"\s*@\s*", "@", v)
    v = re.sub(r"\s*\.\s*", ".", v)
    v = v.replace(" ", "")
    v = v.strip(",;:")

    return v


def _strip_filler_phrases(value: str) -> str:
    """
    Remove common speech fillers and framing phrases from extracted text values.
    Example: "Uh, my name is John" -> "John"
    """
    v = (value or "").strip()
    if not v:
        return ""

    v = re.sub(
        r"^(?:\s*(?:uh+|um+|ah+|er+|hmm+|like|you know|actually|so|well)\s*[,.:-]?\s*)+",
        "",
        v,
        flags=re.IGNORECASE,
    )
    v = re.sub(
        r"^(?:my\s+name\s+is|i\s+am|it's|it\s+is|this\s+is|the\s+answer\s+is|answer\s+is)\s+",
        "",
        v,
        flags=re.IGNORECASE,
    )

    return v.strip(" \t\r\n,.-:")


def _normalize_date_like(value: str) -> str:
    """Convert common spoken date forms to YYYY-MM-DD when possible."""
    text = _strip_filler_phrases(value)
    if not text:
        return ""

    normalized = text.lower()
    normalized = normalized.replace("st", "").replace("nd", "").replace("rd", "").replace("th", "")
    normalized = re.sub(r"[\s,]+", " ", normalized).strip()

    iso_match = re.search(r"\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b", normalized)
    if iso_match:
        year, month, day = map(int, iso_match.groups())
        try:
            return date(year, month, day).isoformat()
        except ValueError:
            return ""

    dm_match = re.search(r"\b(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})\b", normalized)
    if dm_match:
        day, month, year = dm_match.groups()
        year_num = int(year)
        if year_num < 100:
            year_num += 2000 if year_num < 50 else 1900
        try:
            return date(year_num, int(month), int(day)).isoformat()
        except ValueError:
            return ""

    tokens = normalized.split()
    month_index = next((i for i, token in enumerate(tokens) if token in _MONTHS), None)
    if month_index is not None:
        month = _MONTHS[tokens[month_index]]
        day = None
        year = None
        if month_index > 0:
          day_match = re.search(r"\d+", tokens[month_index - 1])
          if day_match:
              day = int(day_match.group())
        if month_index + 1 < len(tokens):
            year_match = re.search(r"\d{2,4}", tokens[month_index + 1])
            if year_match:
                year = int(year_match.group())
                if year < 100:
                    year += 2000 if year < 50 else 1900
        if day is None and month_index + 1 < len(tokens):
            day_match = re.search(r"\d+", tokens[month_index + 1])
            if day_match:
                day = int(day_match.group())
        if day is not None and year is not None:
            try:
                return date(year, month, day).isoformat()
            except ValueError:
                return ""

    day_first = re.search(r"\b(\d{1,2})\s+([a-z]{3,9})\s+(\d{2,4})\b", normalized)
    if day_first:
        day = int(day_first.group(1))
        month_name = day_first.group(2)
        year = int(day_first.group(3))
        if year < 100:
            year += 2000 if year < 50 else 1900
        month = _MONTHS.get(month_name)
        if month:
            try:
                return date(year, month, day).isoformat()
            except ValueError:
                return ""

    return text


def _is_date_field(field_label: str, field_type: str) -> bool:
    label_lower = (field_label or "").lower()
    return field_type == "date" or any(w in label_lower for w in ["dob", "date of birth", "birth date", "incident date", "date"])


# ---------------------------------------------------------------------------
# Role 1: Form Understanding
# ---------------------------------------------------------------------------

_FORM_SYSTEM = (
    "You are a form analysis assistant. Given a DOM snapshot, return a JSON object "
    "with a 'fields' array. Each field MUST have: label (actual question text, use "
    "label_text/aria_label/placeholder, NEVER generic text), type (text/email/number/"
    "date/textarea/select/radio/checkbox), selector (copy exactly), options (array for "
    "select/radio/checkbox). Return ONLY valid JSON."
)


def _trim_snapshot(dom_snapshot):
    trimmed = []
    for el in dom_snapshot:
        entry = {
            "type": el.get("type", "text"),
            "selector": el.get("selector", "")[:120],
        }
        if el.get("label_text"):
            entry["label"] = el["label_text"][:80]
        if el.get("placeholder"):
            entry["placeholder"] = el["placeholder"][:80]
        if el.get("aria_label"):
            entry["aria_label"] = el["aria_label"][:80]
        if el.get("name"):
            entry["name"] = el["name"][:60]
        if el.get("options"):
            entry["options"] = el["options"][:20]
        trimmed.append(entry)
    return trimmed


def extract_form_schema(dom_snapshot):
    fields = _build_schema_from_snapshot(dom_snapshot)
    labeled = sum(1 for f in fields if f.get("label"))
    logger.info("Fast-path: %d/%d fields have labels", labeled, len(fields))

    if labeled == 0 and fields:
        logger.info("LLM fallback: %d fields need label inference", len(fields))
        trimmed = _trim_snapshot(dom_snapshot)
        try:
            raw = _chat(_FORM_SYSTEM, json.dumps(trimmed, ensure_ascii=False), model="llama-3.1-8b-instant")
            result = _extract_json(raw)
            llm_fields = result.get("fields", result) if isinstance(result, dict) else result
            if isinstance(llm_fields, list) and llm_fields:
                logger.info("Gemini returned %d fields", len(llm_fields))
                return llm_fields
        except Exception as exc:
            logger.warning("LLM fallback failed: %s", exc)

    for f in fields:
        if not f.get("label"):
            sel = f.get("selector", "field")
            name = re.sub(r'[#.\[\]"=:>+~*()]', ' ', sel).strip()
            name = re.sub(r'\s+', ' ', name).strip()
            name = re.sub(r'\bentry\b|\b\d{5,}\b', '', name).strip()
            f["label"] = name or "Field"

    return fields


def _build_schema_from_snapshot(dom_snapshot):
    fields = []
    for el in dom_snapshot:
        selector = el.get("selector", "")
        if not selector:
            continue

        label = (
            el.get("label_text")
            or el.get("aria_label")
            or el.get("placeholder")
            or ""
        ).strip()

        if not label:
            name = el.get("name", "")
            if name and not _GFORM_ENTRY.match(name) and not _NUMERIC_ONLY.match(name):
                label = name.replace("_", " ").replace("-", " ")

        raw_type = (el.get("type") or el.get("tag") or "text").lower()
        type_map = {
            "text": "text", "email": "email", "number": "number",
            "date": "date", "textarea": "textarea", "select": "select",
            "select-one": "select", "select-multiple": "select",
            "radio": "radio", "checkbox": "checkbox",
            "tel": "tel",
        }
        field_type = type_map.get(raw_type, "text")

        fields.append({
            "label": label,
            "type": field_type,
            "selector": selector,
            "options": el.get("options") or None,
        })

    return fields


# ---------------------------------------------------------------------------
# Role 2: Entity Mapping
# ---------------------------------------------------------------------------

_MAPPING_SYSTEM = (
    "You are a precise form field value extractor. Given a spoken transcript and a field description, "
    "extract ONLY the value that answers the field. "
    "Return ONLY a JSON object: {\"value\": \"...\", \"confidence\": 0.0-1.0}\n\n"
    "EXTRACTION RULES:\n"
    "- text/name: Strip filler words. 'My name is John Smith' → 'John Smith'. "
    "  'It is John' → 'John'. 'John Smith here' → 'John Smith'.\n"
    "- email: Normalize spoken email. 'john dot smith at gmail dot com' → 'john.smith@gmail.com'. "
    "  'john underscore smith at yahoo dot co dot uk' → 'john_smith@yahoo.co.uk'.\n"
    "- tel/phone: Return ONLY digits, no spaces or dashes. "
    "  'nine eight seven six five four three two one zero' → '9876543210'. "
    "  'plus 91 98765 43210' → '919876543210'.\n"
    "- number: Return only the numeric value. 'third floor' → '3'. 'twenty two' → '22'.\n"
    "- date: Return ISO format YYYY-MM-DD. "
    "  '26th May 2022' → '2022-05-26'. 'today' → today's date. "
    "  'twenty second of April 2024' → '2024-04-22'. "
    "  'April 22' (no year) → use current year.\n"
    "- textarea: Return the COMPLETE transcript verbatim. Do NOT summarize.\n"
    "- radio/select: Return EXACTLY one string from the options array. "
    "  Match by meaning: yes/yeah/yep/correct/sure → 'Yes', no/nope/nah/not really → 'No', "
    "  male/man/guy/he → 'Male', female/woman/girl/lady/she → 'Female'. "
    "  Match the CLOSEST option even if not exact.\n"
    "- checkbox: Return comma-separated matching option strings from the options array.\n"
    "- ID/code (hint: alphanumeric ID): Concatenate ALL characters with NO spaces. "
    "  '2 3 B 9 A 6' → '23B9A6'. Strip ALL separators.\n\n"
    "CONFIDENCE RULES:\n"
    "- 0.9-1.0: Clear, unambiguous answer that directly matches the field.\n"
    "- 0.6-0.9: Answer extracted with minor interpretation.\n"
    "- 0.3-0.6: Uncertain extraction, possible mismatch.\n"
    "- 0.0-0.3: Could not extract a meaningful answer.\n\n"
    "If the transcript is empty, just the field label, or a question phrase, "
    "return {\"value\": \"\", \"confidence\": 0.0}.\n"
    "Return ONLY valid JSON, no explanation, no markdown."
)


@dataclass
class MappingResult:
    mapped_value: str
    confidence: float


_BULK_MAPPING_SYSTEM = (
    "You are a form filling assistant. The user spoke all their form answers in one utterance. "
    "Extract the value for EACH numbered field from the transcript.\n"
    "Return ONLY a JSON object where each key is the field index string ('0', '1', '2'...) "
    "and the value is the extracted answer, or null if not mentioned.\n\n"
    "RULES:\n"
    "- text/name: 'my name is John Smith' → 'John Smith'. Strip filler words.\n"
    "- email: 'john dot smith at gmail dot com' → 'john.smith@gmail.com'.\n"
    "- tel/phone: Return ONLY digits. 'nine eight seven six five four three two one zero' → '9876543210'.\n"
    "- number: 'third floor' → '3'. 'twenty two' → '22'. Return only the number.\n"
    "- date: Return ISO YYYY-MM-DD. '26th May 2022' → '2022-05-26'. 'today' → today's date.\n"
    "- radio/select: Return EXACTLY one string from the options array. "
    "  yes/yeah/correct → 'Yes', no/nope → 'No', male/man → 'Male', female/woman → 'Female'.\n"
    "- checkbox: Return comma-separated matching option strings.\n"
    "- textarea: Return the relevant portion of the transcript verbatim.\n"
    "- If a field is not mentioned in the transcript, return null for that field.\n"
    "- Do NOT invent values. Only extract what was actually spoken.\n\n"
    "Return ONLY valid JSON, no explanation, no markdown.\n"
    "Example: {\"0\": \"John Smith\", \"1\": \"john@gmail.com\", \"2\": \"9876543210\", \"3\": null}"
)


def map_all_fields_groq(transcript: str, fields: list[dict]) -> dict:
    """
    Extract values for ALL fields from a single transcript in one LLM call.
    Returns a dict of {selector: value} — value is None if not found in transcript.
    Uses index-based keys to avoid LLM mangling opaque selector strings.
    """
    # Build numbered field list — avoids asking LLM to echo back UUID selectors
    field_list = []
    for i, f in enumerate(fields):
        entry = {
            "index": i,
            "label": f.get("label", ""),
            "type": f.get("type", "text"),
        }
        if f.get("options"):
            entry["options"] = f["options"]
        field_list.append(entry)

    payload = {
        "transcript": transcript,
        "fields": field_list,
    }

    try:
        raw = _chat(_BULK_MAPPING_SYSTEM, json.dumps(payload, ensure_ascii=False))
    except Exception as exc:
        logger.warning("Bulk mapping LLM unavailable, returning empty mapping fallback: %s", exc)
        return {f.get("selector", "") or f.get("id", ""): None for f in fields}

    try:
        result = _extract_json(raw)
        if not isinstance(result, dict):
            raise ValueError("Expected dict response")

        processed = {}
        for i, f in enumerate(fields):
            sel = f.get("selector", "") or f.get("id", "")
            # LLM returns index as string key e.g. "0", "1"
            val = result.get(str(i))
            if val is None:
                processed[sel] = None
                continue

            val = str(val).strip()
            label_lower = f.get("label", "").lower()
            ftype = f.get("type", "text")

            is_phone = ftype in ("tel",) or any(w in label_lower for w in ["phone", "mobile", "contact", "phno"])
            is_id = not is_phone and any(w in label_lower for w in ["no.", "id", "code", "regd", "roll", "reg"])

            if ftype == "email":
                val = _normalize_email_like(val)
            elif ftype == "date" or any(w in label_lower for w in ["dob", "date of birth", "birth date", "date"]):
                parsed_date = _normalize_date_like(val)
                val = parsed_date if parsed_date else val
            elif is_phone:
                val = re.sub(r'\D', '', val)
            elif is_id:
                val = re.sub(r'[\s,]+', '', val)
            else:
                val = _strip_filler_phrases(val)

            processed[sel] = val if val else None

        logger.info("Bulk mapping result: %s", processed)
        return processed

    except Exception as exc:
        logger.error("Bulk mapping failed: %s", exc)
        return {f.get("selector", "") or f.get("id", ""): None for f in fields}


def map_entity_groq(transcript: str, field_label: str, field_type: str, options=None) -> MappingResult:
    """
    Extract a single field value from a transcript using Gemini.
    Function name kept for backward compatibility with existing route imports.
    """
    field_info = {
        "label": field_label,
        "type": field_type,
        "transcript": transcript,
    }
    if options:
        field_info["options"] = options

    label_lower = field_label.lower()
    is_phone_field = field_type in ("tel",) or any(w in label_lower for w in ["phone", "mobile", "contact", "phno"])
    is_id_field = not is_phone_field and any(w in label_lower for w in ["no.", "id", "code", "regd", "roll", "reg"])
    is_date_field = _is_date_field(field_label, field_type)

    if is_date_field:
        parsed_date = _normalize_date_like(transcript)
        if parsed_date and parsed_date != transcript:
            return MappingResult(mapped_value=parsed_date, confidence=0.92)

    if is_id_field:
        field_info["hint"] = "This is an alphanumeric ID/code. Return it without any commas or spaces."
    elif is_phone_field:
        field_info["hint"] = "This is a phone number. Return only digits, no spaces or dashes."

    try:
        raw = _chat(_MAPPING_SYSTEM, json.dumps(field_info))
    except Exception as exc:
        logger.warning("Single-field mapping LLM unavailable, using transcript fallback: %s", exc)
        value = transcript
        if field_type == "email":
            value = _normalize_email_like(value)
        elif is_date_field:
            parsed_date = _normalize_date_like(value)
            value = parsed_date if parsed_date else value
        elif is_id_field:
            value = re.sub(r'[\s,]+', '', value)
        elif is_phone_field:
            value = re.sub(r'\D', '', value)
        else:
            value = _strip_filler_phrases(value)
        return MappingResult(mapped_value=value, confidence=0.2)

    try:
        result = _extract_json(raw)
        value = str(result.get("value", transcript))
        confidence = float(result.get("confidence", 0.4))
        confidence = max(0.0, min(1.0, confidence))

        if field_type == "email":
            value = _normalize_email_like(value)
        elif is_id_field:
            value = re.sub(r'[\s,]+', '', value)
        elif is_phone_field:
            value = re.sub(r'\D', '', value)
        else:
            value = _strip_filler_phrases(value)

        return MappingResult(mapped_value=value, confidence=confidence)
    except (ValueError, KeyError, TypeError):
        value = transcript
        if field_type == "email":
            value = _normalize_email_like(value)
        elif is_date_field:
            parsed_date = _normalize_date_like(value)
            value = parsed_date if parsed_date else value
        elif is_id_field:
            value = re.sub(r'[\s,]+', '', value)
        elif is_phone_field:
            value = re.sub(r'\D', '', value)
        else:
            value = _strip_filler_phrases(value)
        return MappingResult(mapped_value=value, confidence=0.4)
