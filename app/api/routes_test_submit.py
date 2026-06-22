"""
POST /api/test-submit

Saves form submissions to PostgreSQL (vox_forms, vox_responses, vox_field_values).
Falls back to JSON file if DB is unavailable.
Also handles /api/submissions, /api/save-form, /api/saved-forms.
"""

import csv
import io
import json
import logging
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, BackgroundTasks, Depends
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.dependencies import get_current_user
from app.models.user import User
from app.models.voxform_models import VoxFieldValue, VoxForm, VoxResponse, VoxField
from app.services.webhook_service import build_webhook_headers, trigger_webhook

router = APIRouter()
logger = logging.getLogger(__name__)

SUBMISSIONS_FILE = Path("tests/submissions.json")
SAVED_FORMS_FILE = Path("tests/saved_forms.json")


class TestSubmission(BaseModel):
    model_config = {"extra": "allow"}  # accept any fields from any form
    name: str = "N/A"
    email: str = "N/A"
    submitted_at: str | None = None


def _save_to_json(entry: dict) -> int:
    """Fallback: append entry to JSON file. Returns total count."""
    submissions = []
    if SUBMISSIONS_FILE.exists():
        try:
            submissions = json.loads(SUBMISSIONS_FILE.read_text(encoding="utf-8"))
        except Exception:
            submissions = []
    submissions.append(entry)
    SUBMISSIONS_FILE.parent.mkdir(parents=True, exist_ok=True)
    SUBMISSIONS_FILE.write_text(json.dumps(submissions, indent=2, ensure_ascii=False), encoding="utf-8")
    return len(submissions)


def _save_to_db(entry: dict, db: Session) -> dict:
    """
    Save submission to PostgreSQL.
    - Finds or creates a VoxForm by name
    - Creates a VoxResponse
    - Creates VoxField + VoxFieldValue for each submitted field
    Returns serializable dict of the saved response.
    """
    form_name = entry.get("form_name") or entry.get("name") or "Unnamed Form"

    # Find or create the form
    vox_form = db.query(VoxForm).filter(VoxForm.name == form_name).first()
    if not vox_form:
        vox_form = VoxForm(name=form_name)
        db.add(vox_form)
        db.flush()  # get id without committing

    # Create response
    response = VoxResponse(form_id=vox_form.id)
    db.add(response)
    db.flush()

    # Skip meta fields
    skip_keys = {"form_name", "submitted_at", "name", "email"}
    all_fields = {k: v for k, v in entry.items() if k not in skip_keys and v is not None}
    # Always include name and email
    if entry.get("name") and entry["name"] != "N/A":
        all_fields["name"] = entry["name"]
    if entry.get("email") and entry["email"] != "N/A":
        all_fields["email"] = entry["email"]

    for field_name, value in all_fields.items():
        # Find or create field definition
        vox_field = db.query(VoxField).filter(
            VoxField.form_id == vox_form.id,
            VoxField.field_name == field_name
        ).first()
        if not vox_field:
            vox_field = VoxField(
                form_id=vox_form.id,
                field_name=field_name,
                field_type="text",
                required=False,
            )
            db.add(vox_field)
            db.flush()

        fv = VoxFieldValue(
            response_id=response.id,
            field_id=vox_field.id,
            value=str(value),
            confidence_score=1.0,
        )
        db.add(fv)

    db.commit()
    return {
        "response_id": response.id,
        "form_id": vox_form.id,
        "form_name": vox_form.name,
        "created_at": response.created_at.isoformat(),
        **entry,
    }


def _fire_webhook_if_configured(entry: dict, saved: dict, background_tasks: BackgroundTasks, db: Session) -> None:
    """Fire webhook in background if the form has a webhook_url stored in its schema."""
    try:
        form_name = entry.get("form_name") or "Unnamed Form"
        vox_form = db.query(VoxForm).filter(VoxForm.name == form_name).first()
        if not vox_form:
            logger.info("Webhook check: no form found with name '%s'", form_name)
            return
        schema = vox_form.schema or {}
        webhook_url = schema.get("webhook_url", "").strip()
        logger.info("Webhook check: form='%s' webhook_url='%s'", form_name, webhook_url or "(none)")
        if webhook_url:
            background_tasks.add_task(trigger_webhook, webhook_url, saved)
    except Exception as exc:
        logger.warning("Could not check webhook config: %s", exc)


@router.post("/api/test-submit")
async def test_submit(submission: TestSubmission, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    entry = submission.model_dump()
    if not entry.get("submitted_at"):
        entry["submitted_at"] = datetime.utcnow().isoformat() + "Z"

    # Try PostgreSQL first, fall back to JSON
    try:
        saved = _save_to_db(entry, db)
        total = db.query(VoxResponse).count()
        logger.info("Submission saved to DB: response_id=%s", saved.get("response_id"))
        # Also write to JSON for the widget history panel
        _save_to_json(entry)

        # Fire webhook if form has webhook_url
        _fire_webhook_if_configured(entry, saved, background_tasks, db)

        return {"saved": saved, "total_submissions": total, "storage": "postgresql"}
    except Exception as exc:
        logger.warning("DB save failed (%s), falling back to JSON", exc)
        db.rollback()
        total = _save_to_json(entry)
        return {"saved": entry, "total_submissions": total, "storage": "json"}


@router.get("/api/submissions")
async def get_submissions(db: Session = Depends(get_db)):
    """Return all past submissions — from DB if available, else JSON."""
    try:
        responses = db.query(VoxResponse).order_by(VoxResponse.created_at.desc()).all()
        result = []
        for r in responses:
            row = {
                "response_id": r.id,
                "form_name": r.form.name if r.form else "Unknown",
                "submitted_at": r.created_at.isoformat(),
            }
            for fv in r.field_values:
                row[fv.field.field_name] = fv.value
            result.append(row)
        return {"submissions": result, "total": len(result), "source": "postgresql"}
    except Exception as exc:
        logger.warning("DB query failed (%s), reading JSON", exc)
        if not SUBMISSIONS_FILE.exists():
            return {"submissions": [], "total": 0, "source": "json"}
        try:
            submissions = json.loads(SUBMISSIONS_FILE.read_text(encoding="utf-8"))
            return {"submissions": submissions, "total": len(submissions), "source": "json"}
        except Exception:
            return {"submissions": [], "total": 0, "source": "json"}


@router.post("/api/save-form")
async def save_form(
    schema: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Save a form schema to DB (and JSON fallback)."""
    form_name = schema.get("form_name") or "Unnamed Form"
    # Enforce creator ownership on the server side.
    schema["created_by_email"] = current_user.email
    schema["created_by"] = (current_user.name or current_user.email)
    schema["allow_form_delete"] = bool(schema.get("allow_form_delete", schema.get("allow_delete", False)))
    schema["saved_at"] = datetime.utcnow().isoformat() + "Z"
    logger.info("save-form: name='%s' webhook_url='%s'", form_name, schema.get("webhook_url") or "(none)")

    current_email = str(current_user.email or "").strip().lower()
    current_name = str(current_user.name or "").strip().lower()

    # Save to DB
    vox_form = None
    try:
        existing_forms = db.query(VoxForm).filter(VoxForm.name == form_name).all()
        for candidate in existing_forms:
            candidate_schema = candidate.schema or {}
            creator_email = str(candidate_schema.get("created_by_email") or "").strip().lower()
            creator = str(candidate_schema.get("created_by") or "").strip().lower()
            if creator_email == current_email or creator in {current_email, current_name}:
                vox_form = candidate
                break
        if vox_form:
            vox_form.schema = schema
            vox_form.updated_at = datetime.utcnow()
        else:
            vox_form = VoxForm(name=form_name, schema=schema)
            db.add(vox_form)
        db.commit()
        db.refresh(vox_form)
        logger.info("Form schema saved to DB: id=%s name=%s", vox_form.id, form_name)
    except Exception as exc:
        logger.warning("DB save-form failed (%s), using JSON fallback", exc)
        db.rollback()
        vox_form = None

    # Also write to JSON for offline access
    forms = []
    if SAVED_FORMS_FILE.exists():
        try:
            forms = json.loads(SAVED_FORMS_FILE.read_text(encoding="utf-8"))
        except Exception:
            forms = []
    existing = next(
        (
            i
            for i, f in enumerate(forms)
            if f.get("form_name") == form_name
            and str(f.get("created_by_email") or "").strip().lower() == current_email
        ),
        None,
    )
    if existing is not None:
        forms[existing] = schema
    else:
        forms.append(schema)
    SAVED_FORMS_FILE.parent.mkdir(parents=True, exist_ok=True)
    SAVED_FORMS_FILE.write_text(json.dumps(forms, indent=2, ensure_ascii=False), encoding="utf-8")
    # Include db_id in response so frontend can set selected_form_id correctly
    db_id = vox_form.id if 'vox_form' in dir() and vox_form else None
    return {"saved": schema, "total": len(forms), "db_id": db_id}


@router.delete("/api/forms/{form_id}")
async def delete_form_by_id(form_id: int, db: Session = Depends(get_db)):
    """Delete a form by its integer db_id."""
    vox_form = db.query(VoxForm).filter(VoxForm.id == form_id).first()
    if not vox_form:
        from fastapi import HTTPException
        raise HTTPException(status_code=404, detail=f"Form {form_id} not found")
    schema = vox_form.schema or {}
    if ("allow_form_delete" in schema) and (not bool(schema.get("allow_form_delete", False))):
        from fastapi import HTTPException
        raise HTTPException(
            status_code=403,
            detail="Deletion is disabled for this form. Enable delete permission in form settings first.",
        )
    db.delete(vox_form)
    db.commit()
    logger.info("Form deleted: id=%s name=%s", form_id, vox_form.name)
    return {"deleted": True, "form_id": form_id, "form_name": vox_form.name}


@router.get("/api/forms/{form_id}")
async def get_form_by_id(form_id: str, db: Session = Depends(get_db)):
    """Return a single form schema by its integer db_id or form name, with form_id injected."""
    vox_form = None
    
    # Try to parse as integer ID first
    try:
        db_id = int(form_id)
        vox_form = db.query(VoxForm).filter(VoxForm.id == db_id).first()
    except ValueError:
        # Not an integer, try as form name (used by embed)
        vox_form = db.query(VoxForm).filter(VoxForm.name == form_id).first()
    
    if not vox_form or not vox_form.schema:
        from fastapi import HTTPException
        raise HTTPException(status_code=404, detail=f"Form '{form_id}' not found")

    schema = dict(vox_form.schema)
    schema["db_id"] = vox_form.id
    schema["form_id"] = str(vox_form.id)   # stable string ID used for submission
    schema["form_name"] = vox_form.name
    schema["saved_at"] = vox_form.updated_at.isoformat() + "Z"

    # Ensure every field has a stable string `id` key
    fields = schema.get("fields") or []
    for f in fields:
        if "id" not in f and "field_name" in f:
            f["id"] = f["field_name"]
        elif "id" not in f:
            f["id"] = f.get("label", "field").lower().replace(" ", "_")

    schema["fields"] = fields
    return schema


@router.get("/api/saved-forms")
async def get_saved_forms(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Return saved forms owned by current user from DB, fallback to JSON."""
    try:
        forms_db = db.query(VoxForm).filter(VoxForm.schema.isnot(None)).order_by(VoxForm.updated_at.desc()).all()
        if forms_db:
            result = []
            for f in forms_db:
                entry = dict(f.schema or {})   # copy — never mutate the ORM-tracked JSON
                creator_email = str(entry.get("created_by_email") or "").strip().lower()
                creator = str(entry.get("created_by") or "").strip().lower()
                user_email = str(current_user.email or "").strip().lower()
                user_name = str(current_user.name or "").strip().lower()
                # Only return forms created by the current authenticated user.
                if creator_email and creator_email != user_email:
                    continue
                if not creator_email and creator not in {user_email, user_name}:
                    continue
                entry["db_id"] = f.id
                entry["form_id"] = str(f.id)   # required by fill.js for submission
                entry["form_name"] = f.name
                entry["saved_at"] = f.updated_at.isoformat() + "Z"
                entry["response_count"] = len(f.responses)
                # Ensure every field has a stable string `id` key for fill.js
                for field in entry.get("fields") or []:
                    if "id" not in field:
                        field["id"] = field.get("field_name") or field.get("label", "field").lower().replace(" ", "_")
                result.append(entry)
            return {"forms": result, "total": len(result), "source": "postgresql"}
    except Exception as exc:
        logger.warning("DB get-saved-forms failed (%s), using JSON", exc)

    # JSON fallback
    if not SAVED_FORMS_FILE.exists():
        return {"forms": [], "total": 0, "source": "json"}
    try:
        forms = json.loads(SAVED_FORMS_FILE.read_text(encoding="utf-8"))
        current_email = str(current_user.email or "").strip().lower()
        current_name = str(current_user.name or "").strip().lower()
        owned_forms = []
        for form in forms:
            creator_email = str(form.get("created_by_email") or "").strip().lower()
            creator = str(form.get("created_by") or "").strip().lower()
            if creator_email and creator_email != current_email:
                continue
            if not creator_email and creator not in {current_email, current_name}:
                continue
            owned_forms.append(form)
        return {"forms": owned_forms, "total": len(owned_forms), "source": "json"}
    except Exception:
        return {"forms": [], "total": 0, "source": "json"}


class WebhookProxyRequest(BaseModel):
    webhook_url: str
    data: dict


@router.post("/api/webhook-proxy")
async def webhook_proxy(req: WebhookProxyRequest):
    """
    Proxy webhook POST to external URL from the backend (avoids browser CORS).
    Called by the frontend after form submission.
    """
    import re
    url_pattern = re.compile(r"^https?://[^\s/$.?#].[^\s]*$", re.IGNORECASE)
    if not url_pattern.match(req.webhook_url.strip()):
        from fastapi import HTTPException
        raise HTTPException(status_code=422, detail="Invalid webhook URL")

    import httpx
    payload = {"event": "form.submitted", "data": req.data}
    headers = build_webhook_headers(payload)
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                req.webhook_url,
                json=payload,
                headers=headers,
            )
        logger.info("Webhook proxy → %s status=%d", req.webhook_url, resp.status_code)
        return {"status": resp.status_code, "ok": resp.status_code < 400}
    except Exception as exc:
        logger.warning("Webhook proxy failed: %s", exc)
        return {"status": 0, "ok": False, "error": str(exc)}


@router.get("/api/submissions/export/csv")
async def export_submissions_csv(
    form_name: str | None = None,
    db: Session = Depends(get_db),
):
    """
    Export submissions as a downloadable CSV file.
    Optional query param: ?form_name=Contact+Form to filter by form.
    """
    submissions = []

    # Try DB first
    try:
        query = db.query(VoxResponse).order_by(VoxResponse.created_at.desc())
        if form_name:
            query = query.join(VoxForm).filter(VoxForm.name == form_name)
        responses = query.all()
        for r in responses:
            row = {
                "response_id": r.id,
                "form_name": r.form.name if r.form else "Unknown",
                "submitted_at": r.created_at.isoformat(),
            }
            for fv in r.field_values:
                row[fv.field.field_name] = fv.value
            submissions.append(row)
    except Exception as exc:
        logger.warning("DB export failed (%s), reading JSON", exc)
        if SUBMISSIONS_FILE.exists():
            try:
                all_subs = json.loads(SUBMISSIONS_FILE.read_text(encoding="utf-8"))
                submissions = [
                    s for s in all_subs
                    if not form_name or s.get("form_name") == form_name
                ]
            except Exception:
                submissions = []

    if not submissions:
        # Return empty CSV with just headers
        output = io.StringIO()
        output.write("form_name,submitted_at\r\n")
        output.seek(0)
        return StreamingResponse(
            iter([output.getvalue()]),
            media_type="text/csv",
            headers={"Content-Disposition": "attachment; filename=submissions.csv"},
        )

    # Collect all unique column names across all submissions
    skip_keys = {"response_id", "db_id", "source"}
    all_keys: list[str] = []
    seen_keys: set[str] = set()
    # Priority columns first
    for priority in ["form_name", "submitted_at"]:
        if any(priority in s for s in submissions):
            all_keys.append(priority)
            seen_keys.add(priority)
    for row in submissions:
        for k in row:
            if k not in seen_keys and k not in skip_keys:
                all_keys.append(k)
                seen_keys.add(k)

    output = io.StringIO()
    writer = csv.DictWriter(output, fieldnames=all_keys, extrasaction="ignore", lineterminator="\r\n")
    writer.writeheader()
    for row in submissions:
        writer.writerow({k: row.get(k, "") for k in all_keys})

    output.seek(0)
    filename = f"submissions_{form_name or 'all'}.csv".replace(" ", "_")
    return StreamingResponse(
        iter([output.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f"attachment; filename={filename}"},
    )


@router.get("/api/submissions/export/json")
async def export_submissions_json(
    form_name: str | None = None,
    db: Session = Depends(get_db),
):
    """
    Export submissions as JSON.
    Optional query param: ?form_name=Contact+Form to filter by form.
    """
    try:
        rows = db.query(VoxResponse).order_by(VoxResponse.created_at.desc())
        if form_name:
            rows = rows.join(VoxForm).filter(VoxForm.name == form_name)
        responses = rows.all()
        submissions = []
        for r in responses:
            item = {
                "response_id": r.id,
                "form_name": r.form.name if r.form else "Unknown",
                "submitted_at": r.created_at.isoformat(),
            }
            for fv in r.field_values:
                item[fv.field.field_name] = fv.value
            submissions.append(item)
        return {"submissions": submissions, "total": len(submissions), "source": "postgresql", "format": "json"}
    except Exception as exc:
        logger.warning("DB json export failed (%s), reading JSON", exc)
        if not SUBMISSIONS_FILE.exists():
            return {"submissions": [], "total": 0, "source": "json", "format": "json"}
        try:
            saved = json.loads(SUBMISSIONS_FILE.read_text(encoding="utf-8"))
            if form_name:
                saved = [s for s in saved if s.get("form_name") == form_name]
            return {"submissions": saved, "total": len(saved), "source": "json", "format": "json"}
        except Exception:
            return {"submissions": [], "total": 0, "source": "json", "format": "json"}


