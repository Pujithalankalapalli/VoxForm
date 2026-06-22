"""
FastAPI application entry point.

Registers all routers and configures CORS middleware.
Requirements: 3.1, 7.1, 8.1
"""

import logging
import base64
import json
from pathlib import Path

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

from app.api.routes_voice import router as voice_router
from app.api.routes_voice_bulk import router as voice_bulk_router
from app.api.routes_forms import router as forms_router
from app.api.routes_submit import router as submit_router
from app.api.routes_analyze import router as analyze_router
from app.api.routes_test_submit import router as test_submit_router
from app.api.routes_schema import router as schema_router
from app.api.routes_auth import router as auth_router
from app.api.routes_admin import router as admin_router
from app.api.routes_user_management import router as user_management_router
from app.api.routes_forms_user import router as forms_user_router
from app.services.whisper_service import transcribe_audio, WhisperServiceError

logging.basicConfig(level=logging.INFO)

app = FastAPI(title="VoxForm API", version="0.1.0")


@app.on_event("startup")
async def startup():
    from app.core.database import init_db
    init_db()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,  # must be False when allow_origins=["*"]
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(voice_router)
app.include_router(voice_bulk_router)
app.include_router(forms_router)
app.include_router(submit_router)
app.include_router(analyze_router)
app.include_router(test_submit_router)
app.include_router(schema_router)
app.include_router(auth_router)
app.include_router(admin_router)
app.include_router(user_management_router)
app.include_router(forms_user_router)


@app.websocket("/ws/transcribe")
async def ws_transcribe(websocket: WebSocket):
    """
    Real-time transcription channel.

    Client sends JSON messages:
      {
        "type": "transcribe",
        "audio_base64": "...",
        "filename": "chunk.webm",
        "field_type": "text",
        "field_label": "Full Name"
      }

    Server responds with:
      {"type":"transcript","transcript":"..."}
      {"type":"error","detail":"..."}
    """
    await websocket.accept()
    await websocket.send_json({"type": "ready"})

    try:
        while True:
            raw = await websocket.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                await websocket.send_json({"type": "error", "detail": "Invalid JSON payload"})
                continue

            msg_type = (msg.get("type") or "").strip().lower()
            if msg_type == "ping":
                await websocket.send_json({"type": "pong"})
                continue

            if msg_type != "transcribe":
                await websocket.send_json({"type": "error", "detail": "Unsupported message type"})
                continue

            b64 = (msg.get("audio_base64") or "").strip()
            if not b64:
                await websocket.send_json({"type": "error", "detail": "audio_base64 is required"})
                continue

            try:
                audio_bytes = base64.b64decode(b64)
            except Exception:
                await websocket.send_json({"type": "error", "detail": "Invalid base64 audio"})
                continue

            filename = msg.get("filename") or "chunk.webm"
            field_type = msg.get("field_type") or "text"
            field_label = msg.get("field_label") or ""

            try:
                transcript = transcribe_audio(
                    audio_bytes,
                    filename=filename,
                    field_type=field_type,
                    field_label=field_label,
                )
                try:
                    await websocket.send_json({"type": "transcript", "transcript": transcript})
                except Exception:
                    return  # client disconnected before we could respond
            except WhisperServiceError as exc:
                try:
                    await websocket.send_json({"type": "transcript", "transcript": "", "warning": str(exc)})
                except Exception:
                    return
            except Exception as exc:
                try:
                    await websocket.send_json({"type": "error", "detail": f"Transcription failed: {exc}"})
                except Exception:
                    return

    except WebSocketDisconnect:
        return

# Serve static files with no-cache for JS/CSS to prevent stale browser cache
from fastapi import HTTPException
from fastapi.responses import Response
import mimetypes

@app.get("/static/{file_path:path}", include_in_schema=False)
async def serve_static(file_path: str):
    full_path = _static_dir / file_path
    if not full_path.exists() or not full_path.is_file():
        raise HTTPException(status_code=404)
    mime, _ = mimetypes.guess_type(str(full_path))
    content = full_path.read_bytes()
    headers = {}
    # Prevent caching of JS and CSS so updates are always picked up
    if file_path.endswith(('.js', '.css')):
        headers['Cache-Control'] = 'no-cache, no-store, must-revalidate'
    return Response(content=content, media_type=mime or 'application/octet-stream', headers=headers)

# Serve the widget HTML at /widget
_widget_html = Path(__file__).parent.parent / "widget" / "voxform-widget.html"
_frontend_dist = Path(__file__).parent.parent / "frontend" / "dist"
_frontend_index = _frontend_dist / "index.html"

@app.get("/widget", include_in_schema=False)
async def serve_widget():
    return FileResponse(str(_widget_html), media_type="text/html")

_pages_dir = Path(__file__).parent / "static" / "pages"
_static_dir = Path(__file__).parent / "static"
_static_dir.mkdir(exist_ok=True)

def _page(name: str):
    return FileResponse(
        str(_pages_dir / f"{name}.html"),
        media_type="text/html",
        headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
    )


def _serve_react_or_legacy(legacy_name: str):
    if _frontend_index.exists():
        return FileResponse(
            str(_frontend_index),
            media_type="text/html",
            headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
        )
    return _page(legacy_name)


@app.get("/assets/{file_path:path}", include_in_schema=False)
async def serve_react_assets(file_path: str):
    full_path = _frontend_dist / "assets" / file_path
    if not full_path.exists() or not full_path.is_file():
        raise HTTPException(status_code=404)
    mime, _ = mimetypes.guess_type(str(full_path))
    return Response(
        content=full_path.read_bytes(),
        media_type=mime or "application/octet-stream",
    )


@app.get("/legacy/{page}", include_in_schema=False)
async def serve_legacy_page(page: str):
    legacy_map = {
        "login": "login",
        "register": "register",
        "home": "home",
        "create": "create",
        "fill": "fill",
        "forms": "forms",
        "submissions": "submissions",
        "embed": "embed",
        "admin-dashboard": "admin",
    }
    name = legacy_map.get(page)
    if not name:
        raise HTTPException(status_code=404)
    return _page(name)

@app.get("/login", include_in_schema=False)
async def page_login(): return _serve_react_or_legacy("login")

@app.get("/register", include_in_schema=False)
async def page_register(): return _serve_react_or_legacy("register")

@app.get("/", include_in_schema=False)
async def page_home(): return _serve_react_or_legacy("home")

@app.get("/create", include_in_schema=False)
async def page_create(): return _serve_react_or_legacy("create")

@app.get("/fill", include_in_schema=False)
async def page_fill(): return _serve_react_or_legacy("fill")

@app.get("/forms", include_in_schema=False)
async def page_forms(): return _serve_react_or_legacy("forms")

@app.get("/submissions", include_in_schema=False)
async def page_submissions(): return _serve_react_or_legacy("submissions")

@app.get("/embed", include_in_schema=False)
async def page_embed():
    embed_path = _static_dir / "embed.html"
    return FileResponse(str(embed_path), media_type="text/html",
                        headers={"Cache-Control": "no-cache, no-store, must-revalidate"})

@app.get("/embed-form", include_in_schema=False)
async def page_embed_form():
    """Dedicated embed endpoint — never intercepted by React SPA."""
    embed_path = _static_dir / "embed.html"
    if not embed_path.exists():
        raise HTTPException(status_code=404, detail="embed.html not found")
    return FileResponse(str(embed_path), media_type="text/html",
                        headers={"Cache-Control": "no-cache, no-store, must-revalidate"})

@app.get("/admin-dashboard", include_in_schema=False)
async def page_admin(): return _serve_react_or_legacy("admin")


@app.get("/home", include_in_schema=False)
async def page_home_alias():
    return _serve_react_or_legacy("home")

