import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class FormFieldSchema(BaseModel):
    """Schema for a single form field within a form definition."""

    field_type: str = Field(..., description="Field type: text, email, number, date, textarea, select")
    voice_prompt: str = Field(..., description="Human-readable prompt to guide the user")
    validation_rules: dict[str, Any] | None = Field(default=None, description="Optional validation rules as JSON")


class FormCreateRequest(BaseModel):
    """Request body for POST /api/forms."""

    name: str = Field(..., description="Name of the form")
    created_by: str = Field(..., description="Identifier of the form creator")
    fields: list[FormFieldSchema] = Field(..., description="List of form fields")


class FieldValueSchema(BaseModel):
    """Schema for a single field value within a form submission."""

    field_id: uuid.UUID | str = Field(..., description="Field identifier (UUID or string key)")
    value: str = Field(..., description="Extracted value for the field")
    confidence_score: float = Field(default=1.0, ge=0.0, le=1.0, description="Confidence score in [0, 1]")


class FormSubmitRequest(BaseModel):
    """Request body for POST /user-forms/submit."""

    form_id: uuid.UUID | str = Field(..., description="UUID or identifier of the form being submitted")
    field_values: list[FieldValueSchema] = Field(..., description="List of field values")
    is_draft: bool = Field(default=False, description="Whether this is an auto-saved draft response")
    submission_mode: str | None = Field(default=None, description="typing|voice|hybrid")
    sentiment_label: str | None = Field(default=None, description="optional sentiment label")
    sentiment_score: float | None = Field(default=None, ge=-1.0, le=1.0, description="optional sentiment score")
    voice_metrics: dict[str, Any] | None = Field(default=None, description="optional voice telemetry metrics")


class UserListResponse(BaseModel):
    id: int
    email: str
    role: str
    created_at: datetime
    model_config = ConfigDict(from_attributes=True)


class UserDetailResponse(BaseModel):
    id: int
    email: str
    role: str
    created_at: datetime
    model_config = ConfigDict(from_attributes=True)


class AuthenticatedSubmitResponse(BaseModel):
    response_id: uuid.UUID
    form_id: uuid.UUID | None
    submitted_at: datetime
    user_id: int


class SubmissionListItem(BaseModel):
    response_id: uuid.UUID
    form_id: uuid.UUID | None
    submitted_at: datetime
    user_id: int | None
    model_config = ConfigDict(from_attributes=True)
