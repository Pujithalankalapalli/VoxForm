"""
POST /api/forms

Accepts a FormCreateRequest, persists Form + FormField records,
and returns the created form with its form_id.

Requirements: 7.1, 7.2, 7.3
"""

import uuid
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.models.form import Form
from app.models.form_field import FormField
from app.schemas.form_schema import FormCreateRequest

router = APIRouter()


class FormFieldResponse(BaseModel):
    field_id: uuid.UUID
    field_type: str
    voice_prompt: str
    validation_rules: dict[str, Any] | None


class FormCreateResponse(BaseModel):
    form_id: uuid.UUID
    name: str
    created_by: str
    created_at: datetime
    fields: list[FormFieldResponse]


@router.post("/api/forms", response_model=FormCreateResponse, status_code=201)
def create_form(
    payload: FormCreateRequest,
    db: Session = Depends(get_db),
) -> FormCreateResponse:
    """
    Persist a new Form and its FormField records, then return the created form.
    FastAPI automatically returns 422 when required fields are missing (Requirement 7.3).
    """
    form = Form(
        form_id=uuid.uuid4(),
        name=payload.name,
        created_by=payload.created_by,
        created_at=datetime.utcnow(),
    )
    db.add(form)
    db.flush()  # populate form.form_id before creating children

    db_fields: list[FormField] = []
    for field_schema in payload.fields:
        ff = FormField(
            field_id=uuid.uuid4(),
            form_id=form.form_id,
            field_type=field_schema.field_type,
            voice_prompt=field_schema.voice_prompt,
            validation_rules=field_schema.validation_rules,
        )
        db.add(ff)
        db_fields.append(ff)

    db.commit()
    db.refresh(form)

    return FormCreateResponse(
        form_id=form.form_id,
        name=form.name,
        created_by=form.created_by,
        created_at=form.created_at,
        fields=[
            FormFieldResponse(
                field_id=ff.field_id,
                field_type=ff.field_type,
                voice_prompt=ff.voice_prompt,
                validation_rules=ff.validation_rules,
            )
            for ff in db_fields
        ],
    )
