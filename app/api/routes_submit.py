"""
POST /api/form-submit

Accepts a FormSubmitRequest, validates that the referenced form exists,
persists FormResponse + FieldValue records, and returns the response_id.
After successful save, fires a webhook if the form has a webhook_url configured.

Requirements: 8.1, 8.2, 8.3
"""

import uuid
from datetime import datetime

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.models.field_value import FieldValue
from app.models.form import Form
from app.models.form_response import FormResponse
from app.models.user import User
from app.schemas.form_schema import FormSubmitRequest
from app.services.webhook_service import trigger_webhook
from app.utils.security import verify_token

router = APIRouter()


class FormSubmitResponse(BaseModel):
    response_id: uuid.UUID
    form_id: uuid.UUID
    submitted_at: datetime


def _resolve_authenticated_user(
    authorization: str | None,
    db: Session,
) -> User | None:
    if not authorization:
        return None
    parts = authorization.strip().split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    try:
        payload = verify_token(parts[1])
        user_id = payload.get("user_id")
        if not user_id:
            return None
        return db.query(User).filter(User.id == user_id).first()
    except Exception:
        return None


@router.post("/api/form-submit", response_model=FormSubmitResponse, status_code=201)
def submit_form(
    payload: FormSubmitRequest,
    db: Session = Depends(get_db),
    background_tasks: BackgroundTasks = None,
    request: Request = None,
) -> FormSubmitResponse:
    """
    Persist a FormResponse and all associated FieldValue records.
    Returns 404 if the referenced form_id does not exist (Requirement 8.3).
    Fires webhook in background if form has webhook_url configured.
    """
    # Support direct function calls in tests where FastAPI does not inject BackgroundTasks.
    if background_tasks is None:
        background_tasks = BackgroundTasks()

    authorization = request.headers.get("Authorization") if request else None
    current_user = _resolve_authenticated_user(authorization, db)

    form = db.get(Form, payload.form_id)
    if form is None:
        raise HTTPException(status_code=404, detail=f"Form '{payload.form_id}' not found.")

    response = FormResponse(
        response_id=uuid.uuid4(),
        form_id=payload.form_id,
        submitted_at=datetime.utcnow(),
        user_id=current_user.id if current_user else None,
        is_draft=payload.is_draft,
        field_data={
            "form_id_raw": str(payload.form_id),
            "is_draft": payload.is_draft,
            "fields": [
                {"field_id": str(fv.field_id), "value": fv.value}
                for fv in payload.field_values
            ],
        },
    )
    db.add(response)
    db.flush()

    for fv in payload.field_values:
        db.add(
            FieldValue(
                value_id=uuid.uuid4(),
                response_id=response.response_id,
                field_id=fv.field_id,
                value=fv.value,
                confidence_score=fv.confidence_score,
            )
        )

    db.commit()
    db.refresh(response)

    # Final submit should remove previous draft snapshots for this user/form.
    if current_user and not payload.is_draft:
        raw_form_id = str(payload.form_id)
        candidate_drafts = (
            db.query(FormResponse)
            .filter(FormResponse.user_id == current_user.id)
            .filter(FormResponse.response_id != response.response_id)
            .filter(FormResponse.is_draft == True)  # noqa: E712
            .all()
        )
        stale_drafts = [
            draft
            for draft in candidate_drafts
            if isinstance(draft.field_data, dict) and str(draft.field_data.get("form_id_raw")) == raw_form_id
        ]
        for draft in stale_drafts:
            db.delete(draft)
        if stale_drafts:
            db.commit()

    # Fire webhook in background — does not block the response
    webhook_url = getattr(form, "webhook_url", None)
    if webhook_url:
        webhook_data = {
            "response_id": str(response.response_id),
            "form_id": str(response.form_id),
            "submitted_at": response.submitted_at.isoformat(),
            "field_values": [
                {"field_id": str(fv.field_id), "value": fv.value, "confidence_score": fv.confidence_score}
                for fv in payload.field_values
            ],
        }
        background_tasks.add_task(trigger_webhook, webhook_url, webhook_data)

    return FormSubmitResponse(
        response_id=response.response_id,
        form_id=response.form_id,
        submitted_at=response.submitted_at,
    )
