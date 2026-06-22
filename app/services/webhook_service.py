"""
Webhook Service

Fires an HTTP POST to a configured webhook_url after form submission.
- Validates URL format before sending
- Retries up to 3 times with exponential backoff
- Never blocks the API response (called as a BackgroundTask)
- Logs all attempts, successes, and failures
"""

import asyncio
import hashlib
import hmac
import json
import logging
import re

import httpx
from app.config import settings

logger = logging.getLogger(__name__)

_URL_PATTERN = re.compile(r"^https?://[^\s/$.?#].[^\s]*$", re.IGNORECASE)
_MAX_RETRIES = 3
_RETRY_DELAYS = [1, 2, 4]  # seconds between retries


def is_valid_webhook_url(url: str) -> bool:
    """Basic URL format validation — must be http/https."""
    return bool(url and _URL_PATTERN.match(url.strip()))


def build_webhook_headers(payload: dict) -> dict:
    """
    Build optional webhook signing headers.
    If webhook_signing_secret is not configured, returns empty headers.
    """
    secret = (settings.webhook_signing_secret or "").strip()
    if not secret:
        return {}

    body = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    signature = hmac.new(secret.encode("utf-8"), body, hashlib.sha256).hexdigest()
    return {
        "X-VoxForm-Signature": signature,
        "X-VoxForm-Algorithm": "HMAC-SHA256",
    }


def _infer_provider_from_url(webhook_url: str) -> str:
    u = (webhook_url or "").lower()
    if "zapier.com" in u:
        return "zapier"
    if "make.com" in u or "integromat" in u:
        return "make"
    if "n8n" in u:
        return "n8n"
    if "salesforce" in u:
        return "salesforce"
    return "generic"


def _build_provider_payload(data: dict, provider: str) -> dict:
    p = (provider or "generic").lower().strip()

    if p == "zapier":
        # Zapier webhooks are easiest to consume with flatter payloads.
        return {
            "event": "form.submitted",
            **(data or {}),
        }
    if p in {"make", "n8n"}:
        return {
            "event": "form.submitted",
            "timestamp": (data or {}).get("submitted_at"),
            "data": data,
        }
    if p == "salesforce":
        # Generic outbound format that middleware can map to Salesforce objects.
        return {
            "event": "form.submitted",
            "source": "voxform",
            "record": data,
        }

    return {
        "event": "form.submitted",
        "data": data,
    }


async def trigger_webhook(
    webhook_url: str,
    data: dict,
    provider: str | None = None,
    extra_headers: dict | None = None,
) -> None:
    """
    POST data as JSON to webhook_url.
    Retries up to 3 times on failure. Never raises — logs errors only.
    Designed to run as a FastAPI BackgroundTask.
    """
    if not is_valid_webhook_url(webhook_url):
        logger.warning("Webhook skipped — invalid URL: %s", webhook_url)
        return

    resolved_provider = (provider or "").strip().lower() or _infer_provider_from_url(webhook_url)
    payload = _build_provider_payload(data, resolved_provider)
    headers = build_webhook_headers(payload)
    if isinstance(extra_headers, dict):
        headers.update({str(k): str(v) for k, v in extra_headers.items()})

    async with httpx.AsyncClient(timeout=10.0) as client:
        for attempt in range(1, _MAX_RETRIES + 1):
            try:
                resp = await client.post(webhook_url, json=payload, headers=headers)
                if resp.status_code < 400:
                    logger.info(
                        "Webhook success [attempt %d/%d] → %s (status %d)",
                        attempt, _MAX_RETRIES, webhook_url, resp.status_code,
                    )
                    return
                else:
                    logger.warning(
                        "Webhook non-2xx [attempt %d/%d] → %s (status %d): %s",
                        attempt, _MAX_RETRIES, webhook_url, resp.status_code, resp.text[:200],
                    )
            except Exception as exc:
                logger.warning(
                    "Webhook error [attempt %d/%d] → %s: %s",
                    attempt, _MAX_RETRIES, webhook_url, exc,
                )

            if attempt < _MAX_RETRIES:
                await asyncio.sleep(_RETRY_DELAYS[attempt - 1])

    logger.error(
        "Webhook failed after %d attempts → %s", _MAX_RETRIES, webhook_url
    )
