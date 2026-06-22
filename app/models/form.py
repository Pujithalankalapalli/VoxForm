import uuid
from datetime import datetime

from sqlalchemy import String, DateTime
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.dialects.postgresql import UUID

from app.core.database import Base


class Form(Base):
    __tablename__ = "forms"

    form_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    name: Mapped[str] = mapped_column(String, nullable=False)
    created_by: Mapped[str] = mapped_column(String, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=datetime.utcnow
    )

    fields: Mapped[list["FormField"]] = relationship(  # noqa: F821
        "FormField", back_populates="form", cascade="all, delete-orphan"
    )
    responses: Mapped[list["FormResponse"]] = relationship(  # noqa: F821
        "FormResponse", back_populates="form", cascade="all, delete-orphan"
    )
