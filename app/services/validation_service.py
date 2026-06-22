"""
Validation Service – verifies extracted values against field type rules.

Supported field types:
  - email  : must conform to standard email format
  - number : must be a valid numeric string (int or float)
  - date   : must conform to ISO 8601 date format (YYYY-MM-DD)
  - text   : name/phone/id validation based on field label
  - radio/select/checkbox : must match one of the provided options

Requirements: 5.1, 5.2, 5.3, 5.4
"""

import re
from dataclasses import dataclass
from datetime import date


# ---------------------------------------------------------------------------
# Result type
# ---------------------------------------------------------------------------

@dataclass
class ValidationResult:
    valid: bool
    error: str | None = None  # None when valid=True


# ---------------------------------------------------------------------------
# Patterns
# ---------------------------------------------------------------------------

_EMAIL_PATTERN = re.compile(r"^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$")
_NUMBER_PATTERN = re.compile(r"^-?\d+(\.\d+)?$")
_DATE_PATTERN = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_NAME_PATTERN = re.compile(r"^[a-zA-Z\s\-'\.]+$")
_ALNUM_PATTERN = re.compile(r"^[A-Za-z0-9]+$")

_PLACE_NAMES = {
    "hyderabad", "bangalore", "bengaluru", "mumbai", "delhi", "chennai",
    "kolkata", "pune", "ahmedabad", "jaipur", "lucknow", "india", "usa",
    "uk", "london", "paris", "tokyo", "beijing", "sydney", "toronto",
    "vizag", "visakhapatnam", "vijayawada", "warangal", "guntur", "tirupati",
}


# ---------------------------------------------------------------------------
# Validators
# ---------------------------------------------------------------------------

def validate_email(value: str) -> ValidationResult:
    if _EMAIL_PATTERN.match(value):
        return ValidationResult(valid=True)
    return ValidationResult(valid=False, error="That doesn't look like a valid email address. Please say it again, for example: name at gmail dot com.")


def validate_number(value: str) -> ValidationResult:
    if _NUMBER_PATTERN.match(value):
        return ValidationResult(valid=True)
    return ValidationResult(valid=False, error="Please say a number.")


def validate_date(value: str) -> ValidationResult:
    if not _DATE_PATTERN.match(value):
        return ValidationResult(valid=False, error="Please provide a date in year-month-day format.")
    try:
        date.fromisoformat(value)
        return ValidationResult(valid=True)
    except ValueError:
        return ValidationResult(valid=False, error="That date doesn't exist on the calendar. Please try again.")


def validate_name(value: str, field_label: str = "name") -> ValidationResult:
    stripped = value.strip()
    # Accept single names (e.g. "Prapurna", "John") — min 2 chars
    if len(stripped) < 2:
        return ValidationResult(valid=False, error=f"That's too short for a {field_label}. Please say your full name.")
    # Allow letters, spaces, hyphens, apostrophes, dots (for initials like "J. Smith")
    if not re.match(r"^[a-zA-Z\s\-'\.]+$", stripped):
        return ValidationResult(valid=False, error=f"A {field_label} should only contain letters. Please try again.")
    lower_val = stripped.lower()
    # Only reject if the ENTIRE value is a known place name (not just contains it)
    if lower_val in _PLACE_NAMES:
        return ValidationResult(valid=False, error=f"That sounds like a place name. Please say your {field_label}.")
    return ValidationResult(valid=True)


def validate_phone(value: str) -> ValidationResult:
    digits = re.sub(r"\D", "", value)
    if len(digits) >= 10:
        return ValidationResult(valid=True)
    return ValidationResult(
        valid=False,
        error=f"I only got {len(digits)} digits. A phone number needs 10 digits. Please say all 10 digits clearly."
    )


def validate_id_code(value: str, field_label: str = "registration number") -> ValidationResult:
    clean = re.sub(r"[\s,\-]+", "", value)
    if len(clean) < 6:
        return ValidationResult(
            valid=False,
            error=f"That seems too short for a {field_label}. I got '{clean}' which is only {len(clean)} characters. Please say all characters clearly."
        )
    if not _ALNUM_PATTERN.match(clean):
        return ValidationResult(
            valid=False,
            error=f"The {field_label} should only contain letters and digits. Please try again."
        )
    return ValidationResult(valid=True)


def validate_age(value: str) -> ValidationResult:
    if not _NUMBER_PATTERN.match(value):
        return ValidationResult(valid=False, error="Please say your age as a number.")
    try:
        age = int(float(value))
        if 1 <= age <= 120:
            return ValidationResult(valid=True)
        return ValidationResult(valid=False, error="That age seems out of range. Please say a valid age.")
    except ValueError:
        return ValidationResult(valid=False, error="Please say your age as a number.")


def validate_choice(value: str, options: list[str], field_label: str = "field") -> ValidationResult:
    if not options:
        return ValidationResult(valid=True)
    lower_val = value.lower().strip()
    # Exact match first
    for opt in options:
        if opt.lower().strip() == lower_val:
            return ValidationResult(valid=True)
    # Substring match
    for opt in options:
        opt_lower = opt.lower().strip()
        if lower_val in opt_lower or opt_lower in lower_val:
            return ValidationResult(valid=True)
    opts_str = ", ".join(options[:6])
    return ValidationResult(
        valid=False,
        error=f"I didn't catch a valid choice for {field_label}. Please choose from: {opts_str}."
    )


def _apply_custom_rules(value: str, field_type: str, rules: dict | None) -> ValidationResult:
    if not rules:
        return ValidationResult(valid=True)

    min_val = rules.get("min")
    max_val = rules.get("max")
    min_len = rules.get("min_length")
    max_len = rules.get("max_length")
    min_age = rules.get("min_age")
    max_age = rules.get("max_age")
    pattern = rules.get("pattern")

    if field_type == "number" and _NUMBER_PATTERN.match(value):
        num = float(value)
        if min_val is not None and num < float(min_val):
            return ValidationResult(valid=False, error=f"Value should be at least {min_val}.")
        if max_val is not None and num > float(max_val):
            return ValidationResult(valid=False, error=f"Value should be at most {max_val}.")

    if field_type == "date" and _DATE_PATTERN.match(value):
        try:
            d = date.fromisoformat(value)
            if min_val:
                min_d = date.fromisoformat(str(min_val))
                if d < min_d:
                    return ValidationResult(valid=False, error=f"Date should be on or after {min_val}.")
            if max_val:
                max_d = date.fromisoformat(str(max_val))
                if d > max_d:
                    return ValidationResult(valid=False, error=f"Date should be on or before {max_val}.")

            if min_age is not None or max_age is not None:
                today = date.today()
                age_years = today.year - d.year - ((today.month, today.day) < (d.month, d.day))
                if min_age is not None and age_years < int(min_age):
                    return ValidationResult(valid=False, error=f"Age should be at least {min_age} years.")
                if max_age is not None and age_years > int(max_age):
                    return ValidationResult(valid=False, error=f"Age should be at most {max_age} years.")
        except ValueError:
            pass

    text_len = len((value or "").strip())
    if min_len is not None and text_len < int(min_len):
        return ValidationResult(valid=False, error=f"Value should be at least {min_len} characters.")
    if max_len is not None and text_len > int(max_len):
        return ValidationResult(valid=False, error=f"Value should be at most {max_len} characters.")

    if pattern:
        p = str(pattern).strip()
        lower = p.lower()
        if lower == "email":
            return validate_email(value)
        if lower in {"tel", "phone"}:
            return validate_phone(value)
        try:
            if not re.match(p, value):
                return ValidationResult(valid=False, error="Value does not match required pattern.")
        except re.error:
            return ValidationResult(valid=False, error="Invalid validation pattern configured.")

    return ValidationResult(valid=True)


# ---------------------------------------------------------------------------
# Dispatch
# ---------------------------------------------------------------------------

def validate_field(value: str, field_type: str, field_label: str = "", options: list[str] = None, rules: dict | None = None) -> ValidationResult:
    """
    Validate *value* according to *field_type* and *field_label* context.
    Requirements: 5.1, 5.2, 5.3, 5.4
    """
    label_lower = field_label.lower()

    if field_type == "email":
        base_result = validate_email(value)
    elif field_type == "number":
        base_result = validate_number(value)
    elif field_type == "date":
        base_result = validate_date(value)
    elif field_type in ("phone", "tel"):
        base_result = validate_phone(value)
    elif field_type == "age":
        base_result = validate_age(value)
    elif field_type in ("radio", "select", "checkbox"):
        base_result = validate_choice(value, options or [], field_label)
    else:
        base_result = ValidationResult(valid=True)

    if field_type == "text" and base_result.valid:
        if any(w in label_lower for w in ["phone", "mobile", "contact", "phno", "ph no", "ph.no"]):
            base_result = validate_phone(value)
        if any(w in label_lower for w in ["regd", "reg no", "roll", "registration", "reg.", "regno"]):
            base_result = validate_id_code(value, field_label)
        if "name" in label_lower:
            base_result = validate_name(value, field_label)

    if not base_result.valid:
        return base_result

    return _apply_custom_rules(value, field_type, rules)
