"""
Tests for the phone number pipeline:
  - validate_field with tel/phone types
  - groq_service phone post-processing
  - whisper_service echo detection
  - routes_voice phone flow (mocked Whisper + Groq)
"""

import pytest
from unittest.mock import patch, MagicMock

from app.services.validation_service import validate_field, validate_phone
from app.services.groq_service import map_entity_groq, MappingResult
from app.services.whisper_service import transcribe_audio, WhisperServiceError


# ---------------------------------------------------------------------------
# validate_phone / validate_field("tel") tests
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("value,expected_valid", [
    ("9876543210", True),
    ("98765 43210", True),       # spaces — digits still >= 10
    ("+919876543210", True),     # with country code
    ("987654321", False),        # only 9 digits
    ("12345", False),            # too short
    ("", False),                 # empty
    ("abcdefghij", False),       # no digits
])
def test_validate_phone_direct(value, expected_valid):
    result = validate_phone(value)
    assert result.valid is expected_valid


@pytest.mark.parametrize("field_type", ["tel", "phone"])
def test_validate_field_tel_type(field_type):
    """field_type='tel' and 'phone' both route to phone validation."""
    assert validate_field("9876543210", field_type).valid is True
    assert validate_field("12345", field_type).valid is False


def test_validate_field_text_phone_label():
    """field_type='text' with phone label routes to phone validation."""
    assert validate_field("9876543210", "text", field_label="Phone Number").valid is True
    assert validate_field("123", "text", field_label="Mobile Number").valid is False


def test_validate_phone_error_message_includes_digit_count():
    result = validate_phone("12345")
    assert result.valid is False
    assert "5" in result.error  # mentions how many digits were found


# ---------------------------------------------------------------------------
# groq_service phone post-processing
# ---------------------------------------------------------------------------

def test_groq_phone_strips_non_digits():
    """After Groq maps a phone transcript, non-digits are stripped."""
    with patch("app.services.groq_service._chat") as mock_chat:
        mock_chat.return_value = '{"value": "98 765 43210", "confidence": 0.9}'
        result = map_entity_groq(
            transcript="nine eight seven six five four three two one zero",
            field_label="Phone Number",
            field_type="tel",
        )
    assert result.mapped_value == "9876543210"
    assert result.confidence == 0.9


def test_groq_phone_handles_formatted_number():
    """Groq returns formatted number like '987-654-3210' — digits only after post-process."""
    with patch("app.services.groq_service._chat") as mock_chat:
        mock_chat.return_value = '{"value": "987-654-3210", "confidence": 1.0}'
        result = map_entity_groq(
            transcript="9876543210",
            field_label="Phone Number",
            field_type="tel",
        )
    assert result.mapped_value == "9876543210"


def test_groq_phone_detected_by_label_not_type():
    """Phone detection works even when field_type is 'text' but label says 'phone'."""
    with patch("app.services.groq_service._chat") as mock_chat:
        mock_chat.return_value = '{"value": "98 76 54 32 10", "confidence": 0.95}'
        result = map_entity_groq(
            transcript="nine eight seven six five four three two one zero",
            field_label="phone",
            field_type="text",
        )
    assert result.mapped_value == "9876543210"


# ---------------------------------------------------------------------------
# whisper_service echo detection
# ---------------------------------------------------------------------------

def _make_mock_transcription(text):
    """Return a mock that behaves like Groq transcription response."""
    return text  # response_format="text" returns a plain string


def test_whisper_echo_detection_rejects_prompt_only():
    """If Whisper returns just a prompt echo with nothing after, treat as empty (non-phone field)."""
    with patch("app.services.whisper_service._get_client") as mock_client:
        mock_client.return_value.audio.transcriptions.create.return_value = "Name:"
        with pytest.raises(WhisperServiceError, match="echoed"):
            transcribe_audio(b"x" * 3000, field_type="text", field_label="Full Name")


def test_whisper_phone_no_prompt_passes_digits():
    """Phone fields use no prompt — Whisper digits should pass through directly."""
    with patch("app.services.whisper_service._get_client") as mock_client:
        mock_client.return_value.audio.transcriptions.create.return_value = "9876543210"
        result = transcribe_audio(b"x" * 3000, field_type="tel", field_label="Phone Number")
    assert result == "9876543210"


def test_whisper_returns_digits_directly():
    """Whisper returning plain digits should pass through fine."""
    with patch("app.services.whisper_service._get_client") as mock_client:
        mock_client.return_value.audio.transcriptions.create.return_value = "9876543210"
        result = transcribe_audio(b"x" * 3000, field_type="tel", field_label="Phone Number")
    assert result == "9876543210"


def test_whisper_rejects_empty_transcript():
    """Empty Whisper response raises WhisperServiceError."""
    with patch("app.services.whisper_service._get_client") as mock_client:
        mock_client.return_value.audio.transcriptions.create.return_value = ""
        with pytest.raises(WhisperServiceError):
            transcribe_audio(b"x" * 3000, field_type="text", field_label="Name")


def test_whisper_rejects_too_short_audio():
    """Audio under 2KB raises WhisperServiceError immediately."""
    with pytest.raises(WhisperServiceError, match="short"):
        transcribe_audio(b"x" * 100, field_type="tel", field_label="Phone Number")


# ---------------------------------------------------------------------------
# Full pipeline: routes_voice phone flow (mocked)
# ---------------------------------------------------------------------------

import base64
from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)

def _make_multipart_phone(transcript_return, mapped_return, confidence=1.0):
    """Helper to POST to /api/voice-input with mocked Whisper + Groq."""
    # Minimal valid webm header bytes (just needs to be > 2KB after base64 decode)
    fake_audio = b"\x1a\x45\xdf\xa3" + b"\x00" * 3000
    b64_audio = base64.b64encode(fake_audio).decode()

    with patch("app.api.routes_voice.transcribe_audio", return_value=transcript_return), \
         patch("app.api.routes_voice.map_entity_groq", return_value=MappingResult(mapped_return, confidence)):
        response = client.post(
            "/api/voice-input",
            data={
                "form_id": "test",
                "field_id": "#phone",
                "field_label": "Phone Number",
                "field_type": "tel",
            },
            files={"audio_stream": ("audio.webm", fake_audio, "audio/webm")},
        )
    return response


def test_phone_pipeline_valid_number():
    """10-digit phone number flows through and returns mapped_value."""
    resp = _make_multipart_phone("9876543210", "9876543210", confidence=1.0)
    assert resp.status_code == 200
    data = resp.json()
    assert data["mapped_value"] == "9876543210"
    assert data["validation_error"] is None


def test_phone_pipeline_short_number_returns_validation_error():
    """Fewer than 10 digits triggers validation_error in response."""
    resp = _make_multipart_phone("12345", "12345", confidence=0.9)
    assert resp.status_code == 200
    data = resp.json()
    assert data["mapped_value"] == ""
    assert data["validation_error"] is not None
    assert "10 digits" in data["validation_error"]


def test_phone_pipeline_empty_transcript_returns_empty():
    """Empty Whisper transcript returns empty response (no crash)."""
    fake_audio = b"\x1a\x45\xdf\xa3" + b"\x00" * 3000
    with patch("app.api.routes_voice.transcribe_audio", side_effect=WhisperServiceError("empty")):
        response = client.post(
            "/api/voice-input",
            data={
                "form_id": "test",
                "field_id": "#phone",
                "field_label": "Phone Number",
                "field_type": "tel",
            },
            files={"audio_stream": ("audio.webm", fake_audio, "audio/webm")},
        )
    assert response.status_code == 200
    data = response.json()
    assert data["transcript"] == ""
    assert data["mapped_value"] == ""
