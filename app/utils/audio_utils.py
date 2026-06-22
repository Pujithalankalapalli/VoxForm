"""
Audio format helpers for VoxForm.
"""


def validate_wav_header(audio_bytes: bytes) -> bool:
    """Return True if the bytes start with a RIFF/WAV header."""
    return len(audio_bytes) >= 4 and audio_bytes[:4] == b"RIFF"


def get_audio_size_kb(audio_bytes: bytes) -> float:
    """Return the size of the audio data in kilobytes."""
    return len(audio_bytes) / 1024
