"""
POST /api/analyze-form

Accepts a DOM snapshot from the extension, sends it to Groq for AI-based
form understanding, and returns a structured field schema.
"""

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
import logging

from app.services.groq_service import extract_form_schema

router = APIRouter()
logger = logging.getLogger(__name__)


class DomElement(BaseModel):
    tag: str
    type: str | None = None
    id: str | None = None
    name: str | None = None
    placeholder: str | None = None
    aria_label: str | None = None
    label_text: str | None = None
    options: list[str] | None = None
    nearby_text: str | None = None
    selector: str


class AnalyzeFormRequest(BaseModel):
    elements: list[DomElement]


class FieldSchema(BaseModel):
    label: str
    type: str
    selector: str
    options: list[str] | None = None


class AnalyzeFormResponse(BaseModel):
    fields: list[FieldSchema]


@router.post("/api/analyze-form", response_model=AnalyzeFormResponse)
async def analyze_form(payload: AnalyzeFormRequest) -> AnalyzeFormResponse:
    """
    Use Groq LLM (Role 1) to extract a structured field schema from a DOM snapshot.
    """
    logger.info("analyze-form received %d elements", len(payload.elements))
    if not payload.elements:
        # Return empty fields instead of 422 — let the extension handle the empty case gracefully
        return AnalyzeFormResponse(fields=[])

    snapshot = [el.model_dump(exclude_none=True) for el in payload.elements]

    try:
        fields = extract_form_schema(snapshot)
    except Exception as exc:
        logger.error("Groq extract_form_schema failed: %s", exc, exc_info=True)
        raise HTTPException(status_code=502, detail=f"Groq error: {exc}") from exc

    validated = []
    for f in fields:
        if isinstance(f, dict) and "label" in f and "type" in f and "selector" in f:
            validated.append(
                FieldSchema(
                    label=f["label"],
                    type=f["type"],
                    selector=f["selector"],
                    options=f.get("options"),
                )
            )

    return AnalyzeFormResponse(fields=validated)
