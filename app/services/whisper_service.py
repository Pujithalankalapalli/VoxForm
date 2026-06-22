"""
Whisper STT Service – transcription using Groq's Whisper API.
"""

import io
import logging
import re

from groq import Groq

from app.config import settings

logger = logging.getLogger(__name__)

_client = None

# Whisper hallucination patterns — these appear when audio is silence or noise.
# Whisper invents plausible-sounding text when it has nothing real to transcribe.
_HALLUCINATION_PATTERNS = [
    re.compile(r"^(thank\s+you|thanks)[\s\.\!]*$", re.I),
    re.compile(r"^(you|yeah|yes|no|okay|ok|hmm+|uh+|um+|ah+)[\s\.\!]*$", re.I),
    re.compile(r"(crazy\s+){3,}", re.I),          # "crazy crazy crazy crazy"
    re.compile(r"(\w+\s+){1,3}\1{3,}", re.I),     # any word repeated 3+ times
    re.compile(r"^[\.\s\!\?]+$"),                  # only punctuation
    re.compile(r"^(subscribe|like\s+and\s+subscribe|please\s+subscribe)", re.I),
    re.compile(r"subtitles?\s+by", re.I),
    re.compile(r"transcript\s+by", re.I),
]


class WhisperServiceError(Exception):
    """Raised when transcription fails or returns empty."""


def _get_client() -> Groq:
    global _client
    if _client is None:
        _client = Groq(api_key=settings.groq_api_key)
    return _client


def _is_hallucination(transcript: str) -> bool:
    """Return True if the transcript looks like a Whisper hallucination on silence."""
    t = transcript.strip()
    if not t:
        return True
    # Very short single-word transcripts that are common hallucinations
    if len(t) <= 4 and t.lower() in {"you", "yeah", "yes", "no", "ok", "uh", "um", "ah", "hmm", "the"}:
        return True
    for pattern in _HALLUCINATION_PATTERNS:
        if pattern.search(t):
            return True
    return False


def transcribe_audio(audio_bytes: bytes, filename: str = "audio.webm", field_type: str = "text", field_label: str = "") -> str:
    """
    Transcribe *audio_bytes* using Groq's Whisper API and return the transcript.

    Raises:
        WhisperServiceError: on empty audio, API failure, empty result, or hallucination.
    """
    if not audio_bytes:
        raise WhisperServiceError("No audio data provided.")

    # Raise minimum threshold — less than 4KB is almost certainly silence or too short
    if len(audio_bytes) < 4000:
        raise WhisperServiceError("Audio too short — likely silence.")

    try:
        client = _get_client()

        audio_file = io.BytesIO(audio_bytes)
        audio_file.name = filename

        # Build a SHORT context hint — keep under ~10 words to avoid echo
        label_lower = field_label.lower()
        is_phone = any(w in label_lower for w in ["phone", "mobile", "contact", "phno"]) or field_type == "tel"

        if any(w in label_lower for w in ["dob", "date of birth", "birth date"]):
            prompt = "Date of birth:"
        elif field_type == "date":
            prompt = "Date:"
        elif "name" in label_lower:
            prompt = "Name:"
        elif is_phone:
            prompt = ""  # No prompt for phone — avoids echo
        elif any(w in label_lower for w in ["no.", "id", "code", "regd", "roll", "reg"]):
            prompt = "ID:"
        elif field_type in ["radio", "select", "checkbox"]:
            prompt = ""  # No prompt — let Whisper transcribe naturally
        elif field_type == "email":
            prompt = "Email:"
        elif field_type == "number":
            prompt = "Number:"
        else:
            prompt = ""

        create_kwargs = dict(
            model="whisper-large-v3",
            file=audio_file,
            language="en",
            response_format="text",
            temperature=0.0,
        )
        if prompt:
            create_kwargs["prompt"] = prompt

        transcription = client.audio.transcriptions.create(**create_kwargs)

        if isinstance(transcription, str):
            transcript = transcription.strip()
        elif transcription is None:
            transcript = ""
        elif hasattr(transcription, "text"):
            text_value = getattr(transcription, "text")
            transcript = str(text_value).strip() if text_value is not None else ""
        else:
            transcript = str(transcription).strip()

        logger.info("Groq Whisper raw transcription: '%s' (len=%d)", transcript, len(transcript))

        # Detect prompt echo
        if prompt and transcript:
            prompt_core = prompt.lower().rstrip(": ").strip()
            transcript_lower = transcript.lower()
            if transcript_lower.startswith(prompt_core):
                remainder = transcript[len(prompt_core):].strip().lstrip(":").strip()
                if len(remainder) < 2:
                    logger.warning("Whisper echoed the prompt with no content — treating as empty")
                    raise WhisperServiceError("Audio appears to be silent (Whisper echoed prompt).")

        if not transcript:
            raise WhisperServiceError("Groq Whisper returned an empty transcript.")

        # Detect hallucination — Whisper invents text on silence/noise
        if _is_hallucination(transcript):
            logger.warning("Whisper hallucination detected: %r — treating as empty", transcript)
            raise WhisperServiceError(f"Audio unclear — Whisper returned: '{transcript}'")

        return transcript

    except WhisperServiceError:
        raise
    except Exception as exc:
        logger.error("Groq Whisper API error: %s", exc)
        raise WhisperServiceError(f"Groq Whisper API error: {exc}") from exc
