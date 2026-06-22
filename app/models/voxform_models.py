"""
VoxForm PostgreSQL models — simplified schema as specified.

Tables: forms, fields, responses, field_values
"""

from datetime import datetime

from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, JSON, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


class VoxForm(Base):
    __tablename__ = "vox_forms"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    schema: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # full form schema JSON
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False)

    fields: Mapped[list["VoxField"]] = relationship(
        "VoxField", back_populates="form", cascade="all, delete-orphan"
    )
    responses: Mapped[list["VoxResponse"]] = relationship(
        "VoxResponse", back_populates="form", cascade="all, delete-orphan"
    )


class VoxField(Base):
    __tablename__ = "vox_fields"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    form_id: Mapped[int] = mapped_column(Integer, ForeignKey("vox_forms.id"), nullable=False)
    field_name: Mapped[str] = mapped_column(String(255), nullable=False)
    field_type: Mapped[str] = mapped_column(String(50), nullable=False, default="text")
    required: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    options: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    validation: Mapped[dict | None] = mapped_column(JSON, nullable=True)

    form: Mapped["VoxForm"] = relationship("VoxForm", back_populates="fields")
    values: Mapped[list["VoxFieldValue"]] = relationship(
        "VoxFieldValue", back_populates="field", cascade="all, delete-orphan"
    )


class VoxResponse(Base):
    __tablename__ = "vox_responses"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    form_id: Mapped[int] = mapped_column(Integer, ForeignKey("vox_forms.id"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)

    form: Mapped["VoxForm"] = relationship("VoxForm", back_populates="responses")
    field_values: Mapped[list["VoxFieldValue"]] = relationship(
        "VoxFieldValue", back_populates="response", cascade="all, delete-orphan"
    )


class VoxFieldValue(Base):
    __tablename__ = "vox_field_values"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    response_id: Mapped[int] = mapped_column(Integer, ForeignKey("vox_responses.id"), nullable=False)
    field_id: Mapped[int] = mapped_column(Integer, ForeignKey("vox_fields.id"), nullable=False)
    value: Mapped[str] = mapped_column(Text, nullable=False)
    confidence_score: Mapped[float] = mapped_column(Float, default=1.0, nullable=False)

    response: Mapped["VoxResponse"] = relationship("VoxResponse", back_populates="field_values")
    field: Mapped["VoxField"] = relationship("VoxField", back_populates="values")
