import uuid

from sqlalchemy import String, ForeignKey
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.dialects.postgresql import UUID, JSON

from app.core.database import Base


class FormField(Base):
    __tablename__ = "form_fields"

    field_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    form_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("forms.form_id"), nullable=False
    )
    field_type: Mapped[str] = mapped_column(String, nullable=False)
    voice_prompt: Mapped[str] = mapped_column(String, nullable=False)
    validation_rules: Mapped[dict] = mapped_column(JSON, nullable=True)

    form: Mapped["Form"] = relationship(  # noqa: F821
        "Form", back_populates="fields"
    )
    field_values: Mapped[list["FieldValue"]] = relationship(  # noqa: F821
        "FieldValue", back_populates="field", cascade="all, delete-orphan"
    )

    def __init__(self, **kwargs):
        # Backward compatibility for older callers/tests that still send field_order/prompt.
        field_order = kwargs.pop("field_order", None)
        if "voice_prompt" not in kwargs and "prompt" in kwargs:
            kwargs["voice_prompt"] = kwargs.pop("prompt")

        if field_order is not None:
            rules = kwargs.get("validation_rules")
            if not isinstance(rules, dict):
                rules = {}
            if "field_order" not in rules:
                rules = {**rules, "field_order": field_order}
            kwargs["validation_rules"] = rules

        super().__init__(**kwargs)
