# VoxForm

VoxForm is a voice-enabled form platform with:
- A FastAPI backend for auth, form lifecycle, voice processing, submissions, exports, and admin APIs
- A React frontend for creating forms, filling forms (voice + typing), browsing forms, and managing submissions
- Static embed support so forms can be rendered on external pages

This README is designed so a new developer can run the project quickly.

## What is included

### Frontend features
- Auth flow: register, login, current user
- Form builder:
	- Template search/filter
	- Drag/drop field builder
	- Section-based grouping and grid layout
	- Section add/rename/delete
	- Field-level width control with `grid_span`
- Fill experience:
	- Section-grouped rendering
	- Voice fill modes (`One Go` and `Field by Field`)
	- Live voice caption via WebSocket
	- Browser-level noise suppression (`noiseSuppression`, `echoCancellation`, `autoGainControl`) as best-effort pre-processing
	- Auto-draft while filling
- Forms library:
	- Saved forms
	- Embed code generation
	- Draft management
- Submissions:
	- View submitted JSON data
	- Export CSV and JSON (authenticated)
- Admin dashboard:
	- Users and form analytics
	- Submission JSON inspection

### Backend features
- JWT auth and role-aware access
- Form save/read/delete APIs
- Template APIs
- Voice APIs:
	- Field-level mapping
	- Bulk mapping
	- Voice-to-schema endpoints
	- WebSocket transcription endpoint
- Draft and submission APIs
- Export endpoints for user submissions (CSV/JSON)
- Admin APIs for dashboard and user management
- Static and React route serving from the same FastAPI app

## Repository layout

- `app/`: FastAPI application code
- `frontend/`: React app (Vite)
- `app/static/`: legacy/static assets and embed scripts
- `tests/`: backend test suite
- `requirements.txt`: Python dependencies

## Requirements

Install these before running:

1. Python 3.10+ (recommended 3.10 or 3.11)
2. Node.js 18+ and npm
3. PostgreSQL 14+
4. FFmpeg (required for robust audio handling in voice flows)

Optional but recommended:

1. Conda or virtualenv for Python isolation

## Environment variables

Create a `.env` file at repository root (`c:/documents/Voxform/.env`) with at least:

```env
DATABASE_URL=postgresql://postgres:1234@localhost:5432/voxform
GROQ_API_KEY=your_groq_key_here
JWT_SECRET_KEY=change_this_to_a_long_random_secret
JWT_ALGORITHM=HS256
ACCESS_TOKEN_EXPIRE_MINUTES=30

# Optional
WEBHOOK_SIGNING_SECRET=
AZURE_SPEECH_KEY=
AZURE_SPEECH_REGION=
OPENAI_API_KEY=
```

Notes:
- Voice transcription/mapping uses Groq services. Without `GROQ_API_KEY`, voice features fail or degrade.
- The app reads `.env` from project root via settings.

## Python dependencies

Install backend dependencies from `requirements.txt`:

```powershell
cd c:/documents/Voxform
pip install -r requirements.txt
```

## Frontend dependencies

Install frontend dependencies:

```powershell
cd c:/documents/Voxform/frontend
npm install
```

## Database setup

1. Create the database in PostgreSQL (example name `voxform`).
2. Set `DATABASE_URL` in `.env`.
3. Start backend once: tables are auto-created at startup by `init_db()`.

Example DB URL format:

`postgresql://<user>:<password>@<host>:<port>/<database>`

## How to run

You can run in two modes.

### Mode A: Full development (recommended)

Run backend and frontend separately for hot reload:

1. Backend terminal:

```powershell
cd c:/documents/Voxform
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

2. Frontend terminal:

```powershell
cd c:/documents/Voxform/frontend
npm run dev
```

3. Open frontend URL shown by Vite (usually `http://localhost:5173`).

### Mode B: Backend serves built React

1. Build frontend:

```powershell
cd c:/documents/Voxform/frontend
npm run build
```

2. Start backend:

```powershell
cd c:/documents/Voxform
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

3. Open:

`http://localhost:8000`

In this mode FastAPI serves `frontend/dist` for React routes and assets.

## Useful URLs

- App root: `http://localhost:8000/` (or Vite URL in Mode A)
- API docs: `http://localhost:8000/docs`
- WebSocket transcription: `ws://localhost:8000/ws/transcribe`
- Static embed test page: `http://localhost:8000/static/test_embed.html`

## Testing

Run backend tests:

```powershell
cd c:/documents/Voxform
pytest -q
```

## Common issues

### 1) Voice features failing
- Check `GROQ_API_KEY` in `.env`
- Check backend logs for provider errors (for example rate limits)
- Ensure FFmpeg is installed
- Note: ambient noise handling is currently best-effort at browser capture level, not model-based denoising

### 2) Forms page or drafts returning 500
- Confirm DB is reachable using `DATABASE_URL`
- Restart backend after pulling new code
- Check backend logs for route-level tracebacks

### 3) Exports not downloading from frontend
- Ensure user is logged in
- Export endpoints require Authorization token

### 4) Frontend changes not visible
- In Mode A, verify Vite dev server is running
- In Mode B, rebuild frontend with `npm run build`

## Security and production notes

Before deploying:

1. Replace weak/default secrets in `.env`
2. Restrict CORS origins from `*` to trusted domains
3. Run behind HTTPS
4. Use a production PostgreSQL instance
5. Set proper logging and monitoring

## Quick start checklist

1. Install Python, Node, PostgreSQL, FFmpeg
2. Create `.env` with DB + JWT + Groq values
3. `pip install -r requirements.txt`
4. `cd frontend && npm install`
5. Run Mode A (backend + Vite) or Mode B (build + backend)
6. Open app and login/register

