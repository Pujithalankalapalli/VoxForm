"""
Tests for validation_service.py
"""

import string
import pytest
from hypothesis import given, settings
import hypothesis.strategies as st

from app.services.validation_service import validate_field, validate_email, validate_number, validate_date


# ---------------------------------------------------------------------------
# Helpers / strategies
# ---------------------------------------------------------------------------

# Strategy for strings that are clearly NOT valid emails (no '@' at all)
_no_at_sign = st.text(
    alphabet=st.characters(blacklist_characters="@"),
    min_size=1,
)

# Strategy for valid email local parts and domains
_local = st.text(alphabet=string.ascii_letters + string.digits + "._%+-", min_size=1, max_size=30)
_domain_label = st.text(alphabet=string.ascii_letters + string.digits + "-", min_size=1, max_size=20)
_tld = st.text(alphabet=string.ascii_letters, min_size=2, max_size=6)

_valid_email = st.builds(
    lambda local, domain, tld: f"{local}@{domain}.{tld}",
    local=_local,
    domain=_domain_label,
    tld=_tld,
)


# ---------------------------------------------------------------------------
# Property 5: Email validation rejects malformed values
# Feature: voxform, Property 5: Email validation rejects malformed values
# Validates: Requirements 5.1, 5.4
# ---------------------------------------------------------------------------

@given(_no_at_sign)
@settings(max_examples=100)
def test_email_rejects_no_at_sign(value: str) -> None:
    """
    For any string without an '@' character, email validation SHALL return invalid.
    Strings without '@' can never be valid emails.
    """
    result = validate_field(value, "email")
    assert result.valid is False
    assert result.error is not None


# ---------------------------------------------------------------------------
# Property 6: Valid email passes validation
# Feature: voxform, Property 6: Valid email passes validation
# Validates: Requirements 5.1
# ---------------------------------------------------------------------------

@given(_valid_email)
@settings(max_examples=100)
def test_email_accepts_valid(value: str) -> None:
    """
    For any string conforming to standard email format, email validation SHALL return valid.
    """
    result = validate_field(value, "email")
    assert result.valid is True
    assert result.error is None


# ---------------------------------------------------------------------------
# Unit tests – number validation
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("value", ["42", "0", "-7", "3.14", "-0.5"])
def test_number_valid(value: str) -> None:
    assert validate_field(value, "number").valid is True


@pytest.mark.parametrize("value", ["abc", "12abc", "", "1.2.3", "--5"])
def test_number_invalid(value: str) -> None:
    result = validate_field(value, "number")
    assert result.valid is False


# ---------------------------------------------------------------------------
# Unit tests – date validation
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("value", ["2024-01-15", "2000-12-31", "1999-06-01"])
def test_date_valid(value: str) -> None:
    assert validate_field(value, "date").valid is True


@pytest.mark.parametrize("value", ["15-01-2024", "2024/01/15", "not-a-date", "2024-02-30"])
def test_date_invalid(value: str) -> None:
    result = validate_field(value, "date")
    assert result.valid is False


# ---------------------------------------------------------------------------
# Unit tests – unknown field type passes through
# ---------------------------------------------------------------------------

def test_unknown_field_type_passes() -> None:
    result = validate_field("anything", "textarea")
    assert result.valid is True
