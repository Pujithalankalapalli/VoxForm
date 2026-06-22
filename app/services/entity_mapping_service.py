"""
Entity Mapping Service – converts natural-language transcripts into structured field values.

Rules applied in priority order:
  1. Name pattern  : "My name is X"  → X
  2. Number words  : "I am twenty three years old" → "23"
  3. Rating pattern: "My rating is four" → "4"
  4. Fallback      : return raw transcript with confidence < 0.5
"""

import re
from dataclasses import dataclass

# ---------------------------------------------------------------------------
# Number-word lookup tables
# ---------------------------------------------------------------------------

_ONES: dict[str, int] = {
    "zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5,
    "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10,
    "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14,
    "fifteen": 15, "sixteen": 16, "seventeen": 17, "eighteen": 18,
    "nineteen": 19,
}

_TENS: dict[str, int] = {
    "twenty": 20, "thirty": 30, "forty": 40, "fifty": 50,
    "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90,
}

_ALL_WORDS: dict[str, int] = {**_ONES, **_TENS}


def _words_to_int(text: str) -> int | None:
    """
    Convert a short English number phrase (up to 99) to an integer.
    Returns None if the text cannot be parsed as a number word.
    """
    text = text.strip().lower()
    # Direct lookup (ones or tens)
    if text in _ALL_WORDS:
        return _ALL_WORDS[text]

    # "twenty three", "forty five", etc.
    parts = text.split()
    if len(parts) == 2 and parts[0] in _TENS and parts[1] in _ONES:
        return _TENS[parts[0]] + _ONES[parts[1]]

    return None


# ---------------------------------------------------------------------------
# Public result type
# ---------------------------------------------------------------------------

@dataclass
class MappingResult:
    mapped_value: str
    confidence: float


# ---------------------------------------------------------------------------
# Core mapping function
# ---------------------------------------------------------------------------

# Compiled patterns (case-insensitive)
_NAME_PATTERN = re.compile(
    r"my name is\s+([A-Za-z][A-Za-z\s\-']*?)(?:\s*[,.]|$)", re.IGNORECASE
)

_AGE_PATTERN = re.compile(
    r"i am\s+([a-z\s]+?)(?:\s+years?\s+old|\s*[,.]|$)", re.IGNORECASE
)

_RATING_PATTERN = re.compile(
    r"my rating is\s+([a-z\s]+?)(?:\s*[,.]|$)", re.IGNORECASE
)

_FILLER_PREFIX = re.compile(
    r"^(?:\s*(?:uh+|um+|ah+|er+|like|you know|actually|so|well)\s*[,.:-]?\s*)+",
    re.IGNORECASE,
)


def _strip_filler_prefix(text: str) -> str:
    value = (text or "").strip()
    value = _FILLER_PREFIX.sub("", value)
    value = re.sub(
        r"^(?:my\s+name\s+is|i\s+am|it's|it\s+is|this\s+is)\s+",
        "",
        value,
        flags=re.IGNORECASE,
    )
    return value.strip(" \t\r\n,.-:")


def map_entity(transcript: str, field_type: str = "text") -> MappingResult:
    """
    Extract a structured value from *transcript* for the given *field_type*.

    Priority:
      1. Name pattern
      2. Age / number-word pattern
      3. Rating pattern
      4. Fallback (raw transcript, confidence < 0.5)

    Requirements: 4.1, 4.2, 4.3, 4.4, 4.6
    """
    # --- Rule 1: name pattern ---
    m = _NAME_PATTERN.search(transcript)
    if m:
        name = m.group(1).strip()
        if name:
            return MappingResult(mapped_value=name, confidence=0.95)

    # --- Rule 2: age / number-word pattern ---
    m = _AGE_PATTERN.search(transcript)
    if m:
        phrase = m.group(1).strip()
        value = _words_to_int(phrase)
        if value is not None:
            return MappingResult(mapped_value=str(value), confidence=0.90)

    # --- Rule 3: rating pattern ---
    m = _RATING_PATTERN.search(transcript)
    if m:
        phrase = m.group(1).strip()
        value = _words_to_int(phrase)
        if value is not None:
            return MappingResult(mapped_value=str(value), confidence=0.90)

    # --- Fallback ---
    return MappingResult(mapped_value=_strip_filler_prefix(transcript), confidence=0.40)
