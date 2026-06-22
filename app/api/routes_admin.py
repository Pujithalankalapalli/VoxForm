from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.dependencies import get_current_admin, get_db
from app.models.form import Form
from app.models.form_response import FormResponse
from app.models.user import User
from app.models.voxform_models import VoxForm

router = APIRouter(prefix="/admin", tags=["admin"])


@router.get("/admin-only")
def admin_only(current_user: User = Depends(get_current_admin)):
    return {
        "message": "Welcome, admin!",
        "user_id": current_user.id,
        "role": current_user.role,
    }


@router.get("/forms")
def list_all_submissions(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    # Only final submissions should be shown in admin submissions table.
    responses = (
        db.query(FormResponse)
        .filter(FormResponse.is_draft == False)  # noqa: E712
        .filter(FormResponse.user_id.isnot(None))
        .order_by(FormResponse.submitted_at.desc())
        .all()
    )

    users = db.query(User).all()
    user_by_id = {u.id: u for u in users}

    vox_forms = db.query(VoxForm).all()
    vox_by_id = {f.id: f for f in vox_forms}

    result = []
    for r in responses:
        # Extra guard: keep rows where legacy JSON flag is not draft.
        if r.field_data and r.field_data.get("is_draft") is True:
            continue

        # Resolve form_name from field_data (raw form_id) → vox_forms
        form_name = "Untitled Form"
        raw_form_id = None
        if r.field_data:
            raw_form_id = r.field_data.get("form_id_raw")
        if raw_form_id:
            try:
                vox_form = vox_by_id.get(int(raw_form_id))
                if vox_form:
                    form_name = vox_form.name
            except (ValueError, TypeError):
                pass

        user = user_by_id.get(r.user_id) if r.user_id is not None else None

        schema_label_map = {}
        if vox_form and vox_form.schema:
            for sf in (vox_form.schema.get("fields") or []):
                fid = sf.get("id") or sf.get("field_name") or ""
                if fid:
                    schema_label_map[fid] = sf.get("label") or sf.get("field_name") or fid

        submitted_data = {}
        if r.field_data and r.field_data.get("fields"):
            for fv in r.field_data.get("fields") or []:
                fid = fv.get("field_id", "")
                if not fid:
                    continue
                key = schema_label_map.get(fid) or fid
                submitted_data[key] = fv.get("value", "")

        result.append({
            "form_name": form_name,
            "user_id": r.user_id,
            "user_email": user.email if user else None,
            "user_name": user.name if user else None,
            "submitted_at": r.submitted_at.isoformat() if r.submitted_at else None,
            "submitted_data": submitted_data,
        })

    return result


@router.get("/dashboard")
def admin_dashboard_data(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    users = db.query(User).order_by(User.created_at.asc()).all()
    non_admin_users = [u for u in users if u.role != "admin"]

    responses = db.query(FormResponse).all()
    vox_forms = db.query(VoxForm).all()
    forms = db.query(Form).all()

    # Count only authenticated final submissions in primary metric.
    final_submissions = [
        r for r in responses
        if (r.user_id is not None)
        and (r.is_draft is False)
        and not (r.field_data and r.field_data.get("is_draft") is True)
    ]

    voice_submissions = 0
    typing_submissions = 0
    hybrid_submissions = 0
    sentiment_counts = {"positive": 0, "neutral": 0, "negative": 0}
    voice_attempts_total = 0
    voice_validation_failures_total = 0
    voice_metrics_samples = 0
    transcription_word_edits_total = 0
    transcription_reference_words_total = 0
    for r in final_submissions:
        fd = r.field_data or {}
        mode = str(fd.get("submission_mode") or "typing").lower().strip()
        if mode == "voice":
            voice_submissions += 1
        elif mode == "hybrid":
            hybrid_submissions += 1
        else:
            typing_submissions += 1

        sentiment = fd.get("sentiment") if isinstance(fd.get("sentiment"), dict) else {}
        label = str(sentiment.get("label") or "neutral").lower().strip()
        if label not in sentiment_counts:
            label = "neutral"
        sentiment_counts[label] += 1

        vm = fd.get("voice_metrics") if isinstance(fd.get("voice_metrics"), dict) else {}
        if vm:
            voice_metrics_samples += 1
            attempts = int(vm.get("field_attempts", 0) or 0) + int(vm.get("bulk_attempts", 0) or 0)
            voice_attempts_total += max(0, attempts)
            voice_validation_failures_total += max(0, int(vm.get("validation_failures", 0) or 0))
            transcription_word_edits_total += max(0, int(vm.get("transcription_word_edits", 0) or 0))
            transcription_reference_words_total += max(0, int(vm.get("transcription_reference_words", 0) or 0))

    total_completed = max(1, len(final_submissions))
    voice_pct = round((voice_submissions / total_completed) * 100, 2)
    typing_pct = round((typing_submissions / total_completed) * 100, 2)

    # Integration time KPI: average minutes from form creation to first final submission.
    first_submission_by_raw_form: dict[str, object] = {}
    for r in final_submissions:
        fd = r.field_data if isinstance(r.field_data, dict) else {}
        raw_form = str(fd.get("form_id_raw") or "").strip()
        if not raw_form or not r.submitted_at:
            continue
        prev = first_submission_by_raw_form.get(raw_form)
        if prev is None or r.submitted_at < prev:
            first_submission_by_raw_form[raw_form] = r.submitted_at

    integration_minutes: list[float] = []
    for vf in vox_forms:
        first_submission = first_submission_by_raw_form.get(str(vf.id))
        if not first_submission or not vf.created_at:
            continue
        delta_minutes = (first_submission - vf.created_at).total_seconds() / 60.0
        if delta_minutes >= 0:
            integration_minutes.append(delta_minutes)

    integration_avg = round(sum(integration_minutes) / len(integration_minutes), 2) if integration_minutes else None
    integration_p50 = None
    if integration_minutes:
        sorted_minutes = sorted(integration_minutes)
        mid = len(sorted_minutes) // 2
        if len(sorted_minutes) % 2 == 0:
            integration_p50 = round((sorted_minutes[mid - 1] + sorted_minutes[mid]) / 2, 2)
        else:
            integration_p50 = round(sorted_minutes[mid], 2)

    voice_validation_error_rate_pct = round(
        (voice_validation_failures_total / max(1, voice_attempts_total)) * 100,
        2,
    )
    voice_attempts_avg = round(voice_attempts_total / max(1, voice_metrics_samples), 2)
    # Estimated WER from client-collected transcript-vs-final-value word edits.
    # Only computed when reference words are available.
    voice_wer_estimate_pct = None
    if transcription_reference_words_total > 0:
        voice_wer_estimate_pct = round(
            (transcription_word_edits_total / transcription_reference_words_total) * 100,
            2,
        )

    user_rows = []
    for u in non_admin_users:
        user_final_submissions = [r for r in final_submissions if r.user_id == u.id]
        user_drafts = [
            r for r in responses
            if r.user_id == u.id and ((r.is_draft is True) or (r.field_data and r.field_data.get("is_draft") is True))
        ]

        created_vox = []
        for vf in vox_forms:
            schema = vf.schema or {}
            creator_email = str(schema.get("created_by_email") or "").strip().lower()
            creator = str(schema.get("created_by") or "").strip().lower()
            if creator_email == u.email.lower() or creator == u.email.lower() or creator == (u.name or "").strip().lower():
                created_vox.append(vf)

        created_form = [
            f for f in forms
            if (f.created_by or "").strip().lower() in {u.email.lower(), (u.name or "").strip().lower()}
        ]

        created_form_names = [f.name for f in created_form]
        created_vox_names = [f.name for f in created_vox]
        created_names = list(dict.fromkeys(created_form_names + created_vox_names))

        user_rows.append({
            "id": u.id,
            "name": u.name,
            "email": u.email,
            "role": u.role,
            "created_at": u.created_at.isoformat() if u.created_at else None,
            "created_forms_count": len(created_names),
            "created_forms": created_names,
            "submitted_count": len(user_final_submissions),
            "draft_count": len(user_drafts),
            "last_submitted_at": (
                max((r.submitted_at for r in user_final_submissions if r.submitted_at), default=None).isoformat()
                if user_final_submissions else None
            ),
        })

    return {
        "stats": {
            "users": len(non_admin_users),
            "admins": len(users) - len(non_admin_users),
            "submissions": len(final_submissions),
            "drafts": len([r for r in responses if (r.is_draft is True) or (r.field_data and r.field_data.get("is_draft") is True)]),
            "voice_submissions": voice_submissions,
            "typing_submissions": typing_submissions,
            "hybrid_submissions": hybrid_submissions,
            "mode_share_voice_pct": voice_pct,
            "mode_share_typing_pct": typing_pct,
            "completion_rate_voice_pct": voice_pct,
            "completion_rate_typing_pct": typing_pct,
            "voice_attempts_avg": voice_attempts_avg,
            "voice_validation_error_rate_pct": voice_validation_error_rate_pct,
            "voice_wer_estimate_pct": voice_wer_estimate_pct,
            "integration_time_avg_minutes": integration_avg,
            "integration_time_p50_minutes": integration_p50,
            "sentiment": sentiment_counts,
        },
        "users": user_rows,
    }
