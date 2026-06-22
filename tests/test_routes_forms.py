"""
Property tests for POST /api/forms – form creation round trip.

Feature: voxform, Property 7: Form creation round trip
Validates: Requirements 7.1, 7.2, 9.1, 9.2
"""

import os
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
from app.schemas.form_schema import FormCreateRequest, FormFieldSchema  # noqa: E402
from app.api.routes_forms import create_form  # noqa: E402

_ascii_text = st.text(
    alphabet=st.characters(min_codepoint=32, max_codepoint=126, blacklist_categories=("Cs",)),
    min_size=1,
)

# Rebuild the schema in the configured PostgreSQL database once at module load
Base.metadata.drop_all(_postgres_engine)
Base.metadata.create_all(_postgres_engine)


# ---------------------------------------------------------------------------
# Helper: fresh session per test
# ---------------------------------------------------------------------------

def _make_session():
    """Return a new session bound to the configured PostgreSQL engine."""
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


# ---------------------------------------------------------------------------
# Feature: voxform, Property 7: Form creation round trip
# Validates: Requirements 7.1, 7.2, 9.1, 9.2
# ---------------------------------------------------------------------------

@given(_form_request_strategy)
@h_settings(max_examples=100)
def test_form_creation_round_trip(payload: FormCreateRequest) -> None:
    """
    For any valid form definition payload, creating a form and then querying
    the database SHALL return an equivalent form with all fields intact.
    """
    db = _make_session()
    try:
        response = create_form(payload, db)

        # --- Requirement 9.1: Form persisted with correct fields ---
        db_form = db.query(Form).filter(Form.form_id == response.form_id).first()
        assert db_form is not None, "Form not found in DB after creation"
        assert db_form.name == payload.name
        assert db_form.created_by == payload.created_by

        # --- Requirement 7.1: form_id returned ---
        assert response.form_id is not None

        # --- Requirement 7.2 / 9.2: All fields persisted with correct attributes ---
        db_fields = (
            db.query(FormField)
            .filter(FormField.form_id == response.form_id)
            .all()
        )
        assert len(db_fields) == len(payload.fields), (
            f"Expected {len(payload.fields)} fields, found {len(db_fields)}"
        )

        # Build a lookup by field_type + voice_prompt to verify each input field
        # is represented in the DB (order may differ)
        db_field_tuples = {(f.field_type, f.voice_prompt) for f in db_fields}
        for field_schema in payload.fields:
            assert (field_schema.field_type, field_schema.voice_prompt) in db_field_tuples, (
                f"Field ({field_schema.field_type}, {field_schema.voice_prompt!r}) not found in DB"
            )
    finally:
        db.close()
