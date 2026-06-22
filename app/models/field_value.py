import uuid

from sqlalchemy import String, Float, ForeignKey
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.dialects.postgresql import UUID

from app.core.database import Base


class FieldValue(Base):
    __tablename__ = "field_values"

    value_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    response_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("form_responses.response_id"), nullable=False
    )
    field_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("form_fields.field_id"), nullable=False
    )
    value: Mapped[str] = mapped_column(String, nullable=False)
    confidence_score: Mapped[float] = mapped_column(Float, nullable=False)

    response: Mapped["FormResponse"] = relationship(  # noqa: F821
        "FormResponse", back_populates="field_values"
    )
    field: Mapped["FormField"] = relationship(  # noqa: F821
        "FormField", back_populates="field_values"
    )
