from pydantic import BaseModel, Field


class VoiceInputResponse(BaseModel):
    """Response returned by the /api/voice-input endpoint."""

    transcript: str = Field(..., description="Raw text produced by Speech Service")
    mapped_value: str = Field(..., description="Structured value extracted from transcript")
    confidence: float = Field(..., ge=0.0, le=1.0, description="Confidence score in [0, 1]")
    validation_error: str | None = Field(default=None, description="Validation error message if validation failed")
    clarification_prompt: str | None = Field(
        default=None,
        description="Standardized conversational re-ask prompt for clients",
    )
