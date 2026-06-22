"""
Tests for POST /api/voice-to-schema

Tests the three key cases:
  - "age above 18" → number type with min:18 validation
  - "email" → email type with pattern validation
  - "gender male female" → radio type with options
"""

import pytest
from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)


def call_schema(transcript: str) -> dict:
    """Helper: call /api/voice-to-schema with a text transcript."""
    resp = client.post(
        "/api/voice-to-schema",
        data={"transcript": transcript},
    )
    assert resp.status_code == 200, f"Got {resp.status_code}: {resp.text}"
    return resp.json()


def find_field(fields: list, keyword: str) -> dict | None:
    """Find a field whose id or label contains keyword (case-insensitive)."""
    kw = keyword.lower()
    for f in fields:
        if kw in f.get("id", "").lower() or kw in f.get("label", "").lower():
            return f
    return None


# ---------------------------------------------------------------------------
# Case 1: age above 18 → number + min validation
# ---------------------------------------------------------------------------

def test_age_above_18_type():
    data = call_schema("create a form with age above 18")
    fields = data["schema"]["fields"]
    age = find_field(fields, "age")
    assert age is not None, f"No age field found in {fields}"
    assert age["type"] == "number", f"Expected number, got {age['type']}"


def test_age_above_18_validation():
    data = call_schema("create a form with age above 18")
    fields = data["schema"]["fields"]
    age = find_field(fields, "age")
    assert age is not None
    val = age.get("validation", {})
    assert val.get("min") == 18, f"Expected min=18, got validation={val}"


# ---------------------------------------------------------------------------
# Case 2: email → email type
# ---------------------------------------------------------------------------

def test_email_type():
    data = call_schema("create a form with an email field")
    fields = data["schema"]["fields"]
    email = find_field(fields, "email")
    assert email is not None, f"No email field found in {fields}"
    assert email["type"] == "email", f"Expected email, got {email['type']}"


def test_email_has_prompt():
    data = call_schema("create a form with an email field")
    fields = data["schema"]["fields"]
    email = find_field(fields, "email")
    assert email is not None
    assert email.get("prompt"), "Email field should have a prompt"


# ---------------------------------------------------------------------------
# Case 3: gender male female → radio with options
# ---------------------------------------------------------------------------

def test_gender_radio_type():
    data = call_schema("create a form with gender male female")
    fields = data["schema"]["fields"]
    gender = find_field(fields, "gender")
    assert gender is not None, f"No gender field found in {fields}"
    assert gender["type"] == "radio", f"Expected radio, got {gender['type']}"


def test_gender_has_options():
    data = call_schema("create a form with gender male female")
    fields = data["schema"]["fields"]
    gender = find_field(fields, "gender")
    assert gender is not None
    opts = [o.lower() for o in (gender.get("options") or [])]
    assert "male" in opts, f"Expected 'male' in options, got {opts}"
    assert "female" in opts, f"Expected 'female' in options, got {opts}"


# ---------------------------------------------------------------------------
# Schema structure validation
# ---------------------------------------------------------------------------

def test_schema_has_form_name():
    data = call_schema("create a contact form with name and email")
    assert "form_name" in data["schema"], "Schema must have form_name"
    assert data["schema"]["form_name"]


def test_schema_fields_have_required_keys():
    data = call_schema("create a form with name, email, and phone number")
    for f in data["schema"]["fields"]:
        for key in ("id", "label", "type", "required", "prompt"):
            assert key in f, f"Field missing key '{key}': {f}"


def test_transcript_returned():
    transcript = "create a form with name and email"
    data = call_schema(transcript)
    assert data["transcript"] == transcript


def test_empty_transcript_returns_422():
    resp = client.post("/api/voice-to-schema", data={"transcript": ""})
    assert resp.status_code == 422


def test_complex_form():
    """Full form: name, email, age>18, gender, interests checkbox."""
    data = call_schema(
        "create a registration form with full name required, email required, "
        "age above 18, gender male or female, and interests with options technology health sports"
    )
    fields = data["schema"]["fields"]
    assert len(fields) >= 4

    name = find_field(fields, "name")
    assert name and name["required"] is True

    age = find_field(fields, "age")
    assert age and age["type"] == "number"
    assert age.get("validation", {}).get("min") == 18

    gender = find_field(fields, "gender")
    assert gender and gender["type"] == "radio"

    interests = find_field(fields, "interest")
    if interests:
        assert interests["type"] in ("checkbox", "select")
