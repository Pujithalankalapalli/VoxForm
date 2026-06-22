import uuid
import csv
import io
import json
from datetime import datetime

from fastapi import APIRouter, BackgroundTasks, Depends
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.dependencies import get_current_user, get_db
from app.models.field_value import FieldValue
from app.models.form import Form
from app.models.form_response import FormResponse
from app.models.user import User
from app.schemas.form_schema import (
    AuthenticatedSubmitResponse,
    FormSubmitRequest,
    SubmissionListItem,
)
from app.services.sentiment_service import analyze_form_sentiment
from app.services.webhook_service import trigger_webhook

router = APIRouter(prefix="/user-forms", tags=["user forms"])


def _build_schema_label_map(vox_form) -> dict:
    label_map: dict = {}
    if not vox_form or not vox_form.schema:
        return label_map
    for sf in (vox_form.schema.get("fields") or []):
        fid = sf.get("id") or sf.get("field_name") or ""
        if fid:
            label_map[fid] = sf.get("label") or sf.get("field_name") or fid
    return label_map


def _build_submitted_data(field_data: dict | None, schema_label_map: dict) -> dict:
    submitted_data: dict = {}
    if not field_data or not field_data.get("fields"):
        return submitted_data
    for fv in field_data["fields"]:
        fid = fv.get("field_id", "")
        if not fid:
            continue
        key = schema_label_map.get(fid) or fid
        submitted_data[key] = fv.get("value", "")
    return submitted_data


# ── DIAGNOSTIC ENDPOINT — confirms DB state for draft system ──────────────
@router.get("/debug/draft-status")
def draft_debug(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Returns diagnostic info about the draft system.
    Visit /user-forms/debug/draft-status (with auth token) to see:
    - Whether is_draft column exists
    - Total responses for this user
    - How many have is_draft=true in field_data JSON
    - Raw sample of latest 3 responses
    """
    from sqlalchemy import text
    result = {"user_id": current_user.id, "checks": {}}

    # Check 1: does is_draft column exist?
    try:
        db.execute(text("SELECT is_draft FROM form_responses LIMIT 1"))
        result["checks"]["is_draft_column_exists"] = True
    except Exception as e:
        result["checks"]["is_draft_column_exists"] = False
        result["checks"]["is_draft_column_error"] = str(e)

    # Check 2: total responses for this user
    try:
        total = db.execute(
            text("SELECT COUNT(*) FROM form_responses WHERE user_id = :uid"),
            {"uid": current_user.id}
        ).scalar()
        result["checks"]["total_responses"] = total
    except Exception as e:
        result["checks"]["total_responses_error"] = str(e)

    # Check 3: responses with is_draft=true in field_data JSON
    try:
        draft_count = db.execute(
            text("""
                SELECT COUNT(*) FROM form_responses
                WHERE user_id = :uid
                  AND field_data IS NOT NULL
                  AND (field_data->>'is_draft')::boolean = true
            """),
            {"uid": current_user.id}
        ).scalar()
        result["checks"]["field_data_draft_count"] = draft_count
    except Exception as e:
        result["checks"]["field_data_draft_count_error"] = str(e)

    # Check 4: is_draft column count (if column exists)
    if result["checks"].get("is_draft_column_exists"):
        try:
            col_draft_count = db.execute(
                text("SELECT COUNT(*) FROM form_responses WHERE user_id = :uid AND is_draft = true"),
                {"uid": current_user.id}
            ).scalar()
            result["checks"]["is_draft_column_count"] = col_draft_count
        except Exception as e:
            result["checks"]["is_draft_column_count_error"] = str(e)

    # Check 5: latest 3 raw responses
    try:
        rows = db.execute(
            text("""
                SELECT response_id, submitted_at, field_data
                FROM form_responses
                WHERE user_id = :uid
                ORDER BY submitted_at DESC
                LIMIT 3
            """),
            {"uid": current_user.id}
        ).fetchall()
        result["latest_responses"] = [
            {
                "response_id": str(r[0]),
                "submitted_at": str(r[1]),
                "field_data_is_draft": (r[2] or {}).get("is_draft") if r[2] else None,
                "field_data_form_id": (r[2] or {}).get("form_id_raw") if r[2] else None,
                "field_count": len((r[2] or {}).get("fields", [])) if r[2] else 0,
            }
            for r in rows
        ]
    except Exception as e:
        result["latest_responses_error"] = str(e)

    return result

# ✅ SUBMIT FORM
@router.post("/submit", response_model=AuthenticatedSubmitResponse, status_code=201)
def authenticated_submit(
    payload: FormSubmitRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    background_tasks: BackgroundTasks = None,
):
    import logging
    logger = logging.getLogger(__name__)

    if background_tasks is None:
        background_tasks = BackgroundTasks()

    # Try to resolve form_id to a real forms.form_id UUID
    form_uuid = None
    try:
        candidate = uuid.UUID(str(payload.form_id))
        if db.get(Form, candidate):
            form_uuid = candidate
    except (ValueError, AttributeError):
        pass

    sentiment_label = payload.sentiment_label
    sentiment_score = payload.sentiment_score
    if sentiment_label is None or sentiment_score is None:
        auto_label, auto_score = analyze_form_sentiment([
            {"field_id": str(fv.field_id), "value": fv.value}
            for fv in payload.field_values
        ])
        sentiment_label = sentiment_label or auto_label
        if sentiment_score is None:
            sentiment_score = auto_score

    submission_mode = (payload.submission_mode or "typing").strip().lower()
    if submission_mode not in {"typing", "voice", "hybrid"}:
        submission_mode = "typing"

    field_data = {
        "form_id_raw": str(payload.form_id),
        "is_draft": payload.is_draft,   # always stored in JSON regardless of column
        "submission_mode": submission_mode,
        "voice_metrics": payload.voice_metrics or {},
        "sentiment": {
            "label": sentiment_label,
            "score": sentiment_score,
        },
        "fields": [
            {"field_id": str(fv.field_id), "value": fv.value}
            for fv in payload.field_values
        ],
    }

    # Try with is_draft column first; fall back if column doesn't exist yet
    response = None
    try:
        response = FormResponse(
            response_id=uuid.uuid4(),
            form_id=form_uuid,
            submitted_at=datetime.utcnow(),
            user_id=current_user.id,
            is_draft=payload.is_draft,
            field_data=field_data,
        )
        db.add(response)
        db.flush()
    except Exception as exc:
        logger.warning("[/submit] is_draft column not available (%s) — saving without it", exc)
        db.rollback()
        # Retry without is_draft column — field_data JSON still carries the flag
        response = FormResponse(
            response_id=uuid.uuid4(),
            form_id=form_uuid,
            submitted_at=datetime.utcnow(),
            user_id=current_user.id,
            field_data=field_data,
        )
        db.add(response)
        db.flush()

    for fv in payload.field_values:
        try:
            fv_uuid = uuid.UUID(str(fv.field_id))
        except (ValueError, AttributeError):
            continue

        from app.models.form_field import FormField
        if not db.get(FormField, fv_uuid):
            continue

        db.add(
            FieldValue(
                value_id=uuid.uuid4(),
                response_id=response.response_id,
                field_id=fv_uuid,
                value=fv.value,
                confidence_score=fv.confidence_score,
            )
        )

    db.commit()
    db.refresh(response)

    # Final submit should end draft lifecycle for this user/form.
    if not payload.is_draft:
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

    # Fire webhook for final (non-draft) submissions when the saved form schema has one.
    if not payload.is_draft:
        try:
            from app.models.voxform_models import VoxForm

            raw_form_id = str(payload.form_id)
            webhook_url = ""
            webhook_provider = ""
            webhook_headers = None
            try:
                vox_form = db.query(VoxForm).filter(VoxForm.id == int(raw_form_id)).first()
                schema = vox_form.schema if vox_form else {}
                webhook_url = str((schema or {}).get("webhook_url") or "").strip()
                webhook_provider = str((schema or {}).get("webhook_provider") or "").strip().lower()
                maybe_headers = (schema or {}).get("webhook_headers")
                if isinstance(maybe_headers, dict):
                    webhook_headers = {str(k): str(v) for k, v in maybe_headers.items()}
            except (ValueError, TypeError):
                webhook_url = ""
                webhook_provider = ""
                webhook_headers = None

            if webhook_url:
                webhook_data = {
                    "response_id": str(response.response_id),
                    "form_id": raw_form_id,
                    "submitted_at": response.submitted_at.isoformat(),
                    "user_id": response.user_id,
                    "submission_mode": submission_mode,
                    "fields": [
                        {"field_id": str(fv.field_id), "value": fv.value}
                        for fv in payload.field_values
                    ],
                }
                background_tasks.add_task(
                    trigger_webhook,
                    webhook_url,
                    webhook_data,
                    webhook_provider or None,
                    webhook_headers,
                )
        except Exception as exc:
            logger.warning("[/submit] webhook scheduling skipped: %s", exc)

    return AuthenticatedSubmitResponse(
        response_id=response.response_id,
        form_id=response.form_id,
        submitted_at=response.submitted_at,
        user_id=response.user_id,
    )


# ✅ GET MY DRAFT RESPONSES — auto-saved drafts from fill page
@router.get("/drafts")
def my_drafts(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    import logging
    logger = logging.getLogger(__name__)
    from app.models.voxform_models import VoxForm

    # Try querying via is_draft column (requires migration 764644372e14)
    # Fall back to scanning field_data JSON if the column doesn't exist yet
    try:
        responses = (
            db.query(FormResponse)
            .filter(FormResponse.user_id == current_user.id)
            .filter(FormResponse.is_draft == True)  # noqa: E712
            .order_by(FormResponse.submitted_at.desc())
            .all()
        )
    except Exception as exc:
        logger.warning("[/user-forms/drafts] is_draft column query failed (%s) — falling back to raw SQL scan", exc)
        db.rollback()
        try:
            from sqlalchemy import text
            rows = db.execute(
                text("""
                    SELECT response_id, form_id, submitted_at, field_data
                    FROM form_responses
                    WHERE user_id = :uid
                      AND field_data IS NOT NULL
                      AND (field_data->>'is_draft')::boolean = true
                    ORDER BY submitted_at DESC
                """),
                {"uid": current_user.id}
            ).fetchall()

            # Reconstruct minimal FormResponse-like objects from raw rows
            class _Row:
                def __init__(self, r):
                    self.response_id = r[0]
                    self.form_id = r[1]
                    self.submitted_at = r[2]
                    self.field_data = r[3] if isinstance(r[3], dict) else {}

            responses = [_Row(r) for r in rows]
            logger.info("[/user-forms/drafts] raw SQL fallback found %d drafts", len(responses))
        except Exception as exc2:
            logger.error("[/user-forms/drafts] raw SQL fallback also failed: %s", exc2)
            return []

    logger.info("[/user-forms/drafts] user=%s found %d draft responses", current_user.id, len(responses))

    # Any form that already has a final submission should no longer show drafts.
    submitted_form_ids = set()
    submitted_responses = (
        db.query(FormResponse)
        .filter(FormResponse.user_id == current_user.id)
        .filter(FormResponse.is_draft == False)  # noqa: E712
        .all()
    )
    for submitted in submitted_responses:
        if not isinstance(submitted.field_data, dict):
            continue
        raw_id = submitted.field_data.get("form_id_raw")
        if raw_id:
            submitted_form_ids.add(str(raw_id))

    # Deduplicate: keep only the latest draft per form_id_raw
    seen: dict = {}
    for r in responses:
        raw_id = (r.field_data or {}).get("form_id_raw", str(r.response_id))
        if raw_id not in seen:
            seen[raw_id] = r

    result = []
    for r in seen.values():
        form_name = "Untitled Form"
        raw_form_id = None
        vox_form = None
        if r.field_data:
            raw_form_id = r.field_data.get("form_id_raw")
        if raw_form_id:
            if str(raw_form_id) in submitted_form_ids:
                continue
            try:
                vox_form = db.query(VoxForm).filter(VoxForm.id == int(raw_form_id)).first()
                if vox_form:
                    form_name = vox_form.name
            except (ValueError, TypeError):
                pass

        # Build field_values map keyed by field_id for "Continue" — restore partial answers
        field_values: dict = {}
        if r.field_data and r.field_data.get("fields"):
            for fv in r.field_data["fields"]:
                fid = fv.get("field_id", "")
                val = fv.get("value", "")
                if fid and val:
                    # Use label from vox_form schema if available, else raw field_id
                    label = fid
                    if vox_form and vox_form.schema:
                        for sf in (vox_form.schema.get("fields") or []):
                            if sf.get("id") == fid or sf.get("field_name") == fid:
                                label = sf.get("label") or fid
                                break
                    field_values[label] = val

        result.append({
            "response_id": str(r.response_id),
            "form_id": raw_form_id,
            "form_name": form_name,
            "saved_at": r.submitted_at.isoformat() + "Z",
            "field_values": field_values,
            "type": "fill",   # explicit type so frontend can distinguish without relying on merge order
        })

    logger.info("[/user-forms/drafts] returning %d deduplicated drafts", len(result))
    return result


# ✅ GET A SINGLE DRAFT RESPONSE — used by fill.js to restore saved field values
@router.get("/drafts/{response_id}")
def get_draft(
    response_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    from fastapi import HTTPException
    try:
        rid = uuid.UUID(response_id)
    except ValueError:
        raise HTTPException(status_code=422, detail="Invalid response_id")

    r = db.query(FormResponse).filter(
        FormResponse.response_id == rid,
        FormResponse.user_id == current_user.id,
        FormResponse.is_draft == True,  # noqa: E712
    ).first()
    if not r:
        raise HTTPException(status_code=404, detail="Draft not found")

    # Return field_values as a list of {field_id, value} for easy restoration
    fields = []
    if r.field_data and r.field_data.get("fields"):
        for fv in r.field_data["fields"]:
            fid = fv.get("field_id", "")
            val = fv.get("value", "")
            if fid and val:
                fields.append({"field_id": fid, "value": val})

    return {
        "response_id": str(r.response_id),
        "form_id": (r.field_data or {}).get("form_id_raw"),
        "field_values": fields,
    }


# ✅ DELETE A DRAFT RESPONSE
@router.delete("/drafts/{response_id}")
def delete_draft(
    response_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    from fastapi import HTTPException
    try:
        rid = uuid.UUID(response_id)
    except ValueError:
        raise HTTPException(status_code=422, detail="Invalid response_id")

    r = db.query(FormResponse).filter(
        FormResponse.response_id == rid,
        FormResponse.user_id == current_user.id,
        FormResponse.is_draft == True,  # noqa: E712
    ).first()
    if not r:
        raise HTTPException(status_code=404, detail="Draft not found")

    db.delete(r)
    db.commit()
    return {"deleted": True, "response_id": response_id}


# ✅ GET MY SUBMISSIONS — rich response with field values and form name
@router.get("/my")
def my_submissions(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    from app.models.voxform_models import VoxForm
    responses = (
        db.query(FormResponse)
        .filter(FormResponse.user_id == current_user.id)
        .filter(FormResponse.is_draft == False)  # noqa: E712 — exclude auto-saved drafts
        .order_by(FormResponse.submitted_at.desc())
        .all()
    )

    result = []
    for r in responses:
        # Try to resolve form name from vox_forms using the raw form_id stored in field_data
        form_name = "Untitled Form"
        raw_form_id = None
        vox_form = None
        if r.field_data:
            raw_form_id = r.field_data.get("form_id_raw")
        if raw_form_id:
            try:
                vox_form = db.query(VoxForm).filter(VoxForm.id == int(raw_form_id)).first()
                if vox_form:
                    form_name = vox_form.name
            except (ValueError, TypeError):
                pass

        fields = []
        if r.field_data and r.field_data.get("fields"):
            # Try to enrich UUID field_ids with labels from the saved vox_form schema
            schema_fields = _build_schema_label_map(vox_form)

            for fv in r.field_data["fields"]:
                fid = fv.get("field_id", "")
                label = schema_fields.get(fid) or fid
                fields.append({
                    "field_id": label,
                    "value": fv.get("value", ""),
                })

        submitted_data = {item["field_id"]: item["value"] for item in fields if item.get("field_id")}

        result.append({
            "response_id": str(r.response_id),
            "form_id": str(r.form_id) if r.form_id else None,
            "form_name": form_name,
            "submitted_at": r.submitted_at.isoformat() + "Z",
            "user_id": r.user_id,
            "fields": fields,
            "submitted_data": submitted_data,
        })

    return result


@router.get("/export/csv")
def export_my_submissions_csv(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    from app.models.voxform_models import VoxForm

    responses = (
        db.query(FormResponse)
        .filter(FormResponse.user_id == current_user.id)
        .filter(FormResponse.is_draft == False)  # noqa: E712
        .order_by(FormResponse.submitted_at.desc())
        .all()
    )

    rows = []
    all_keys: list[str] = ["form_name"]
    seen = {"form_name"}

    for r in responses:
        form_name = "Untitled Form"
        raw_form_id = (r.field_data or {}).get("form_id_raw") if r.field_data else None
        vox_form = None
        if raw_form_id:
            try:
                vox_form = db.query(VoxForm).filter(VoxForm.id == int(raw_form_id)).first()
                if vox_form:
                    form_name = vox_form.name
            except (ValueError, TypeError):
                pass

        schema_map = _build_schema_label_map(vox_form)
        submitted_data = _build_submitted_data(r.field_data if isinstance(r.field_data, dict) else None, schema_map)
        row = {"form_name": form_name, **submitted_data}
        rows.append(row)

        for key in row:
            if key not in seen:
                all_keys.append(key)
                seen.add(key)

    output = io.StringIO()
    writer = csv.DictWriter(output, fieldnames=all_keys, extrasaction="ignore", lineterminator="\r\n")
    writer.writeheader()
    for row in rows:
        writer.writerow({k: row.get(k, "") for k in all_keys})

    output.seek(0)
    return StreamingResponse(
        iter([output.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=my_submitted_data.csv"},
    )


@router.get("/export/json")
def export_my_submissions_json(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    from app.models.voxform_models import VoxForm

    responses = (
        db.query(FormResponse)
        .filter(FormResponse.user_id == current_user.id)
        .filter(FormResponse.is_draft == False)  # noqa: E712
        .order_by(FormResponse.submitted_at.desc())
        .all()
    )

    submitted = []
    for r in responses:
        form_name = "Untitled Form"
        raw_form_id = (r.field_data or {}).get("form_id_raw") if r.field_data else None
        vox_form = None
        if raw_form_id:
            try:
                vox_form = db.query(VoxForm).filter(VoxForm.id == int(raw_form_id)).first()
                if vox_form:
                    form_name = vox_form.name
            except (ValueError, TypeError):
                pass

        schema_map = _build_schema_label_map(vox_form)
        submitted_data = _build_submitted_data(r.field_data if isinstance(r.field_data, dict) else None, schema_map)
        submitted.append({
            "form_name": form_name,
            "submitted_data": submitted_data,
        })

    content = json.dumps({"submissions": submitted, "total": len(submitted)}, ensure_ascii=False, indent=2)
    return StreamingResponse(
        iter([content]),
        media_type="application/json",
        headers={"Content-Disposition": "attachment; filename=my_submitted_data.json"},
    )