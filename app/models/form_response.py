import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, JSON
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.dialects.postgresql import UUID

from app.core.database import Base
from app.models.user import User  # noqa: F401


class FormResponse(Base):
    __tablename__ = "form_responses"

    response_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    form_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("forms.form_id", ondelete="SET NULL"), nullable=True
    )
    submitted_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=datetime.utcnow
    )
    user_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, default=None
    )
    # Stores submitted field values as JSON so they're always available regardless of FK constraints
    field_data: Mapped[dict | None] = mapped_column(JSON, nullable=True, default=None)
    # True when this response is an auto-saved draft (not a final submission)
    is_draft: Mapped[bool] = mapped_column(Boolean(), default=False, nullable=False)

    form: Mapped["Form"] = relationship(  # noqa: F821
        "Form", back_populates="responses"
    )
    field_values: Mapped[list["FieldValue"]] = relationship(  # noqa: F821
        "FieldValue", back_populates="response", cascade="all, delete-orphan"
    )
