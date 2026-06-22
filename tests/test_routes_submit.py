"""
Property tests for POST /api/form-submit – form submission round trip.

# Feature: voxform, Property 8: Form submission persists all field values
# Validates: Requirements 8.1, 8.2
"""

import os
import uuid

import hypothesis.strategies as st
from hypothesis import given, settings as h_settings
from sqlalchemy.orm import sessionmaker

import app.core.database as _db_module  # noqa: E402

_postgres_engine = _db_module.engine

from app.core.database import Base  # noqa: E402
from app.models.form import Form  # noqa: F401,E402
from app.models.form_field import FormField  # noqa: F401,E402
from app.models.form_response import FormResponse  # noqa: F401,E402
from app.models.field_value import FieldValue  # noqa: F401,E402
from app.schemas.form_schema import (  # noqa: E402
    FormCreateRequest,
    FormFieldSchema,
    FormSubmitRequest,
    FieldValueSchema,
)
from app.api.routes_forms import create_form  # noqa: E402
from app.api.routes_submit import submit_form  # noqa: E402

_ascii_text = st.text(
    alphabet=st.characters(min_codepoint=32, max_codepoint=126, blacklist_categories=("Cs",)),
    min_size=1,
)

# Rebuild the schema once at module load
Base.metadata.drop_all(_postgres_engine)
Base.metadata.create_all(_postgres_engine)


# ---------------------------------------------------------------------------
# Helper
# ---------------------------------------------------------------------------

def _make_session():
    Session = sessionmaker(bind=_postgres_engine)
    return Session()


# ---------------------------------------------------------------------------
# Strategies
# ---------------------------------------------------------------------------

_field_types = st.sampled_from(["text", "email", "number", "date", "textarea", "select"])

_field_schema_strategy = st.builds(
    FormFieldSchema,
    field_type=_field_types,
    voice_prompt=_ascii_text.map(lambda value: value[:80]),
    validation_rules=st.none(),
)

_form_request_strategy = st.builds(
    FormCreateRequest,
    name=_ascii_text.map(lambda value: value[:60]),
    created_by=_ascii_text.map(lambda value: value[:40]),
    fields=st.lists(_field_schema_strategy, min_size=1, max_size=5),
)

_confidence_strategy = st.floats(min_value=0.0, max_value=1.0, allow_nan=False, allow_infinity=False)
_value_strategy = _ascii_text.map(lambda value: value[:100])


# ---------------------------------------------------------------------------
# Feature: voxform, Property 8: Form submission persists all field values
# Validates: Requirements 8.1, 8.2
# ---------------------------------------------------------------------------

@given(_form_request_strategy, st.data())
@h_settings(max_examples=100)
def test_form_submission_round_trip(form_payload: FormCreateRequest, data: st.DataObject) -> None:
    """
    For any valid form submission payload, all submitted field values SHALL be
    retrievable from the database with matching values and confidence scores.
    """
    db = _make_session()
    try:
        # First create a form so we have a valid form_id and real field UUIDs
        form_response = create_form(form_payload, db)
        form_id = form_response.form_id
        field_ids = [f.field_id for f in form_response.fields]

        # Build field values for every field in the form
        field_values = [
            FieldValueSchema(
                field_id=fid,
                value=data.draw(_value_strategy),
                confidence_score=data.draw(
                    st.floats(min_value=0.0, max_value=1.0, allow_nan=False, allow_infinity=False)
                ),
            )
            for fid in field_ids
        ]

        submit_payload = FormSubmitRequest(form_id=form_id, field_values=field_values)

        # Submit the form
        submit_response = submit_form(submit_payload, db)

        # --- Requirement 8.1: FormResponse persisted ---
        db_response = db.query(FormResponse).filter(
            FormResponse.response_id == submit_response.response_id
        ).first()
        assert db_response is not None, "FormResponse not found in DB after submission"
        assert db_response.form_id == form_id

        # --- Requirement 8.1 + 8.2: All FieldValues persisted with correct value and confidence ---
        db_field_values = db.query(FieldValue).filter(
            FieldValue.response_id == submit_response.response_id
        ).all()

        assert len(db_field_values) == len(field_values), (
            f"Expected {len(field_values)} field values, found {len(db_field_values)}"
        )

        # Build lookup by field_id for easy comparison
        db_fv_by_field = {fv.field_id: fv for fv in db_field_values}
        for submitted in field_values:
            assert submitted.field_id in db_fv_by_field, (
                f"FieldValue for field_id {submitted.field_id} not found in DB"
            )
            db_fv = db_fv_by_field[submitted.field_id]
            assert db_fv.value == submitted.value, (
                f"Value mismatch: expected {submitted.value!r}, got {db_fv.value!r}"
            )
            assert abs(db_fv.confidence_score - submitted.confidence_score) < 1e-6, (
                f"Confidence mismatch: expected {submitted.confidence_score}, got {db_fv.confidence_score}"
            )
    finally:
        db.close()
