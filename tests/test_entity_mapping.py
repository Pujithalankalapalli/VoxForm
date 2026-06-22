"""
Tests for entity_mapping_service.py
"""

from hypothesis import given, settings
import hypothesis.strategies as st

from app.services.entity_mapping_service import map_entity


# Feature: voxform, Property 1: Entity mapping never returns empty for non-empty transcript
# Validates: Requirements 4.1, 4.6
@given(st.text(min_size=1))
@settings(max_examples=100)
def test_mapping_never_empty(transcript: str) -> None:
    """For any non-empty transcript, map_entity must return a non-empty mapped_value."""
    result = map_entity(transcript, "text")
    assert result.mapped_value != ""


# Feature: voxform, Property 2: Confidence score is always in [0, 1]
# Validates: Requirements 4.5
@given(st.text(min_size=1), st.sampled_from(["text", "email", "number", "date", "textarea", "select"]))
@settings(max_examples=100)
def test_confidence_in_range(transcript: str, field_type: str) -> None:
    """For any transcript and field type, confidence must be in [0.0, 1.0]."""
    result = map_entity(transcript, field_type)
    assert 0.0 <= result.confidence <= 1.0


# Feature: voxform, Property 3: Known name patterns extract correctly
# Validates: Requirements 4.2
@given(st.from_regex(r"[A-Za-z][A-Za-z\s\-']{0,30}", fullmatch=True).map(str.strip).filter(lambda n: len(n) > 0))
@settings(max_examples=100)
def test_name_pattern_extraction(name: str) -> None:
    """For any transcript matching 'My name is X', map_entity must return X as the mapped value."""
    transcript = f"My name is {name}"
    result = map_entity(transcript, "text")
    assert result.mapped_value == name


# Feature: voxform, Property 4: Number word transcripts map to integers
# Validates: Requirements 4.3, 4.4
_NUMBER_WORDS = [
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight",
    "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen",
    "sixteen", "seventeen", "eighteen", "nineteen",
    "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety",
]

_TENS_WORDS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
_ONES_WORDS = [
    "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
    "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen",
    "sixteen", "seventeen", "eighteen", "nineteen",
]

_compound_number_strategy = st.one_of(
    st.sampled_from(_NUMBER_WORDS),
    st.tuples(st.sampled_from(_TENS_WORDS), st.sampled_from(_ONES_WORDS)).map(lambda t: f"{t[0]} {t[1]}"),
)


@given(_compound_number_strategy)
@settings(max_examples=100)
def test_number_word_maps_to_integer(number_word: str) -> None:
    """For any transcript containing a spelled-out number, map_entity must return the integer string."""
    transcript = f"I am {number_word} years old"
    result = map_entity(transcript, "number")
    # The mapped value must be a valid integer string
    assert result.mapped_value.isdigit(), (
        f"Expected integer string for transcript '{transcript}', got '{result.mapped_value}'"
    )
