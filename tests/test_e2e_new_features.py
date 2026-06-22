"""
End-to-End Test Suite for Teammate-Added Features (Without Hypothesis)

Tests all new features integrated from the teammate codebase:
1. User authentication (register, login, get current user)
2. Admin dashboard (admin-only endpoint, list all submissions)  
3. User-authenticated form submissions (drafts, tracking)
4. User management (list users, get user details, delete user)
5. Draft support in form responses
6. Admin access control

Uses PostgreSQL only, no hypothesis or inline fixtures.
"""

import uuid
from datetime import datetime
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session, sessionmaker

import pytest

# Import database module (uses configured PostgreSQL)
import app.core.database as _db_module

# Use the configured PostgreSQL engine for E2E tests
_postgres_engine = _db_module.engine

# Now safe to import the app
from app.main import app
from app.core.database import Base
from app.models.form import Form
from app.models.form_field import FormField
from app.models.form_response import FormResponse
from app.models.field_value import FieldValue
from app.models.user import User
from app.utils.security import hash_password

# Create tables in PostgreSQL once at module load
# Drop and recreate to ensure clean state
Base.metadata.drop_all(_postgres_engine)
Base.metadata.create_all(_postgres_engine)

CLIENT = TestClient(app)
TEST_USER_EMAIL = "test@example.com"
TEST_USER_PASSWORD = "TestPass123!"
TEST_ADMIN_EMAIL = "admin@example.com"
TEST_ADMIN_PASSWORD = "AdminPass123!"


@pytest.fixture
def reset_db():
    """Reset database before each test."""
    Base.metadata.drop_all(_postgres_engine)
    Base.metadata.create_all(_postgres_engine)
    yield
    Base.metadata.drop_all(_postgres_engine)
    Base.metadata.create_all(_postgres_engine)


@pytest.fixture
def db_session():
    """Database session fixture for PostgreSQL."""
    SessionLocal = sessionmaker(bind=_postgres_engine)
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def create_test_form(db: Session, name: str = "Test Form") -> uuid.UUID:
    """Helper to create a test form."""
    form = Form(form_id=uuid.uuid4(), name=name, created_by="test_user")
    db.add(form)
    
    field = FormField(
        field_id=uuid.uuid4(),
        form_id=form.form_id,
        field_type="text",
        voice_prompt="What is your name?",
        field_order=0,
    )
    db.add(field)
    db.commit()
    db.refresh(form)
    return form.form_id


def create_admin_user(db: Session, email: str, password: str) -> User:
    """Helper to create an admin user in database."""
    user = User(
        email=email,
        password=hash_password(password),
        name="Admin User",
        role="admin",
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


# ── TEST: USER REGISTRATION ────────────────────────────────────────────

def test_user_registration_success(reset_db):
    """Test successful user registration with valid credentials."""
    response = CLIENT.post(
        "/auth/register",
        json={
            "email": TEST_USER_EMAIL,
            "password": TEST_USER_PASSWORD,
            "name": "Test User",
        },
    )
    assert response.status_code == 201
    data = response.json()
    
    assert data["email"] == TEST_USER_EMAIL
    assert data["role"] == "user"
    assert "id" in data
    assert data["id"] is not None


def test_user_registration_duplicate_email(reset_db):
    """Test registration fails with duplicate email."""
    # Register first user
    CLIENT.post(
        "/auth/register",
        json={
            "email": TEST_USER_EMAIL,
            "password": TEST_USER_PASSWORD,
            "name": "Test User",
        },
    )
    
    # Try to register with the same email
    response = CLIENT.post(
        "/auth/register",
        json={
            "email": TEST_USER_EMAIL,
            "password": "DifferentPass123!",
            "name": "Another User",
        },
    )
    assert response.status_code == 409


# ── TEST: USER LOGIN ────────────────────────────────────────────────────

def test_user_login_success(reset_db):
    """Test successful login returns access token."""
    # Register user first
    CLIENT.post(
        "/auth/register",
        json={
            "email": TEST_USER_EMAIL,
            "password": TEST_USER_PASSWORD,
            "name": "Test User",
        },
    )
    
    # Login
    response = CLIENT.post(
        "/auth/login",
        data={
            "username": TEST_USER_EMAIL,
            "password": TEST_USER_PASSWORD,
        },
    )
    assert response.status_code == 200
    data = response.json()
    
    assert "access_token" in data
    assert data["token_type"] == "bearer"


def test_user_login_invalid_password(reset_db):
    """Test login fails with wrong password."""
    # Register user
    CLIENT.post(
        "/auth/register",
        json={
            "email": TEST_USER_EMAIL,
            "password": TEST_USER_PASSWORD,
            "name": "Test User",
        },
    )
    
    # Try login with wrong password
    response = CLIENT.post(
        "/auth/login",
        data={
            "username": TEST_USER_EMAIL,
            "password": "wrongpassword",
        },
    )
    assert response.status_code == 401


# ── TEST: GET CURRENT USER ────────────────────────────────────────────

def test_get_current_user(reset_db):
    """Test getting current user info with valid token."""
    # Register and login
    CLIENT.post(
        "/auth/register",
        json={
            "email": TEST_USER_EMAIL,
            "password": TEST_USER_PASSWORD,
            "name": "Test User",
        },
    )
    
    login_response = CLIENT.post(
        "/auth/login",
        data={
            "username": TEST_USER_EMAIL,
            "password": TEST_USER_PASSWORD,
        },
    )
    token = login_response.json()["access_token"]
    
    # Get current user
    response = CLIENT.get(
        "/auth/me",
        headers={"Authorization": f"Bearer {token}"}
    )
    assert response.status_code == 200
    data = response.json()
    
    assert data["email"] == TEST_USER_EMAIL
    assert data["role"] == "user"


def test_get_current_user_no_token(reset_db):
    """Test getting current user fails without token."""
    response = CLIENT.get("/auth/me")
    assert response.status_code == 403


# ── TEST: FORM SUBMISSION ────────────────────────────────────────────

def test_create_and_submit_form_authenticated(reset_db, db_session):
    """Test authenticated form submission with user tracking."""
    # Register and login
    CLIENT.post(
        "/auth/register",
        json={
            "email": TEST_USER_EMAIL,
            "password": TEST_USER_PASSWORD,
            "name": "Test User",
        },
    )
    
    login_response = CLIENT.post(
        "/auth/login",
        data={
            "username": TEST_USER_EMAIL,
            "password": TEST_USER_PASSWORD,
        },
    )
    token = login_response.json()["access_token"]
    
    # Create form
    form_id = create_test_form(db_session, "My First Form")
    
    # Get form fields
    form = db_session.query(Form).filter(Form.form_id == form_id).first()
    field_ids = [f.field_id for f in form.fields]
    
    # Submit form (authenticated)
    response = CLIENT.post(
        "/api/form-submit",
        json={
            "form_id": str(form_id),
            "field_values": [
                {
                    "field_id": str(field_ids[0]),
                    "value": "John Doe",
                    "confidence_score": 0.99,
                }
            ],
        },
        headers={"Authorization": f"Bearer {token}"}
    )
    assert response.status_code == 201
    data = response.json()
    
    assert "response_id" in data
    assert data["form_id"] == str(form_id)


# ── TEST: ADMIN-ONLY ENDPOINT ────────────────────────────────────────

def test_admin_only_endpoint_unauthorized(reset_db):
    """Test admin endpoint rejects non-admin users."""
    # Register regular user and login
    CLIENT.post(
        "/auth/register",
        json={
            "email": TEST_USER_EMAIL,
            "password": TEST_USER_PASSWORD,
            "name": "Regular User",
        },
    )
    
    login_response = CLIENT.post(
        "/auth/login",
        data={
            "username": TEST_USER_EMAIL,
            "password": TEST_USER_PASSWORD,
        },
    )
    token = login_response.json()["access_token"]
    
    # Try to access admin endpoint
    response = CLIENT.get(
        "/admin/admin-only",
        headers={"Authorization": f"Bearer {token}"}
    )
    assert response.status_code == 403


def test_admin_only_endpoint_authorized(reset_db, db_session):
    """Test admin endpoint grants access to admin users."""
    # Create admin user
    create_admin_user(db_session, TEST_ADMIN_EMAIL, TEST_ADMIN_PASSWORD)
    
    # Login as admin
    login_response = CLIENT.post(
        "/auth/login",
        data={
            "username": TEST_ADMIN_EMAIL,
            "password": TEST_ADMIN_PASSWORD,
        },
    )
    token = login_response.json()["access_token"]
    
    # Access admin endpoint
    response = CLIENT.get(
        "/admin/admin-only",
        headers={"Authorization": f"Bearer {token}"}
    )
    assert response.status_code == 200
    data = response.json()
    
    assert "message" in data
    assert "Welcome, admin!" in data["message"]
    assert data["role"] == "admin"


# ── TEST: ADMIN USER MANAGEMENT ────────────────────────────────────────

def test_admin_list_users(reset_db, db_session):
    """Test admin can list all users."""
    # Create admin user
    admin = create_admin_user(db_session, TEST_ADMIN_EMAIL, TEST_ADMIN_PASSWORD)
    
    # Login as admin
    login_response = CLIENT.post(
        "/auth/login",
        data={
            "username": TEST_ADMIN_EMAIL,
            "password": TEST_ADMIN_PASSWORD,
        },
    )
    token = login_response.json()["access_token"]
    
    # List users
    response = CLIENT.get(
        "/admin/users",
        headers={"Authorization": f"Bearer {token}"}
    )
    assert response.status_code == 200
    data = response.json()
    
    assert isinstance(data, list)
    assert len(data) >= 1
    emails = [u["email"] for u in data]
    assert TEST_ADMIN_EMAIL in emails


def test_admin_get_user_details(reset_db, db_session):
    """Test admin can get specific user details."""
    # Create admin and regular user
    admin = create_admin_user(db_session, TEST_ADMIN_EMAIL, TEST_ADMIN_PASSWORD)
    
    user = User(
        email="user@example.com",
        password=hash_password("UserPass123!"),
        name="Regular User",
        role="user",
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    
    # Login as admin
    login_response = CLIENT.post(
        "/auth/login",
        data={
            "username": TEST_ADMIN_EMAIL,
            "password": TEST_ADMIN_PASSWORD,
        },
    )
    token = login_response.json()["access_token"]
    
    # Get user details
    response = CLIENT.get(
        f"/admin/users/{user.id}",
        headers={"Authorization": f"Bearer {token}"}
    )
    assert response.status_code == 200
    data = response.json()
    
    assert data["email"] == "user@example.com"
    assert data["role"] == "user"


def test_admin_delete_user(reset_db, db_session):
    """Test admin can delete a user."""
    # Create admin and regular user
    admin = create_admin_user(db_session, TEST_ADMIN_EMAIL, TEST_ADMIN_PASSWORD)
    
    user = User(
        email="user@example.com",
        password=hash_password("UserPass123!"),
        name="Regular User",
        role="user",
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    user_id = user.id
    
    # Login as admin
    login_response = CLIENT.post(
        "/auth/login",
        data={
            "username": TEST_ADMIN_EMAIL,
            "password": TEST_ADMIN_PASSWORD,
        },
    )
    token = login_response.json()["access_token"]
    
    # Delete user
    response = CLIENT.delete(
        f"/admin/users/{user_id}",
        headers={"Authorization": f"Bearer {token}"}
    )
    assert response.status_code == 200
    
    # Verify user is deleted
    verify_response = CLIENT.get(
        f"/admin/users/{user_id}",
        headers={"Authorization": f"Bearer {token}"}
    )
    assert verify_response.status_code == 404


def test_admin_cannot_delete_own_account(reset_db, db_session):
    """Test admin cannot delete their own account."""
    # Create admin
    admin = create_admin_user(db_session, TEST_ADMIN_EMAIL, TEST_ADMIN_PASSWORD)
    
    # Login as admin
    login_response = CLIENT.post(
        "/auth/login",
        data={
            "username": TEST_ADMIN_EMAIL,
            "password": TEST_ADMIN_PASSWORD,
        },
    )
    token = login_response.json()["access_token"]
    
    # Try to delete own account
    response = CLIENT.delete(
        f"/admin/users/{admin.id}",
        headers={"Authorization": f"Bearer {token}"}
    )
    assert response.status_code == 400
    assert "Cannot delete your own account" in response.json()["detail"]


# ── TEST: DRAFT SUPPORT ────────────────────────────────────────────

def test_draft_form_submission(reset_db, db_session):
    """Test draft form submission support."""
    # Register and login user
    CLIENT.post(
        "/auth/register",
        json={
            "email": TEST_USER_EMAIL,
            "password": TEST_USER_PASSWORD,
            "name": "Test User",
        },
    )
    
    login_response = CLIENT.post(
        "/auth/login",
        data={
            "username": TEST_USER_EMAIL,
            "password": TEST_USER_PASSWORD,
        },
    )
    token = login_response.json()["access_token"]
    
    # Create form
    form_id = create_test_form(db_session, "Draft Test Form")
    form = db_session.query(Form).filter(Form.form_id == form_id).first()
    field_ids = [f.field_id for f in form.fields]
    
    # Submit as draft
    response = CLIENT.post(
        "/api/form-submit",
        json={
            "form_id": str(form_id),
            "field_values": [
                {
                    "field_id": str(field_ids[0]),
                    "value": "Partial Response",
                    "confidence_score": 0.85,
                }
            ],
            "is_draft": True,
        },
        headers={"Authorization": f"Bearer {token}"}
    )
    assert response.status_code == 201
    data = response.json()
    
    # Verify draft flag is saved
    submission = db_session.query(FormResponse).filter(
        FormResponse.response_id == uuid.UUID(data["response_id"])
    ).first()
    assert submission is not None
    assert submission.is_draft == True


# ── INTEGRATION: COMPLETE WORKFLOW ────────────────────────────────────

def test_complete_workflow(reset_db, db_session):
    """
    Complete E2E workflow:
    1. User registers
    2. User logs in
    3. Submits form
    4. Admin views submissions
    """
    # Step 1: User Registration
    reg_response = CLIENT.post(
        "/auth/register",
        json={
            "email": TEST_USER_EMAIL,
            "password": TEST_USER_PASSWORD,
            "name": "E2E Test User",
        },
    )
    assert reg_response.status_code == 201
    
    # Step 2: User Login
    login_response = CLIENT.post(
        "/auth/login",
        data={
            "username": TEST_USER_EMAIL,
            "password": TEST_USER_PASSWORD,
        },
    )
    assert login_response.status_code == 200
    user_token = login_response.json()["access_token"]
    
    # Step 3: Create and Submit Form
    form_id = create_test_form(db_session, "E2E Test Form")
    form = db_session.query(Form).filter(Form.form_id == form_id).first()
    field_ids = [f.field_id for f in form.fields]
    
    submit_response = CLIENT.post(
        "/api/form-submit",
        json={
            "form_id": str(form_id),
            "field_values": [
                {
                    "field_id": str(field_ids[0]),
                    "value": "E2E Test Response",
                    "confidence_score": 0.95,
                }
            ],
        },
        headers={"Authorization": f"Bearer {user_token}"}
    )
    assert submit_response.status_code == 201
    
    # Step 4: Admin Views Submission
    admin = create_admin_user(db_session, TEST_ADMIN_EMAIL, TEST_ADMIN_PASSWORD)
    admin_login = CLIENT.post(
        "/auth/login",
        data={
            "username": TEST_ADMIN_EMAIL,
            "password": TEST_ADMIN_PASSWORD,
        },
    )
    admin_token = admin_login.json()["access_token"]
    
    admin_submissions = CLIENT.get(
        "/admin/forms",
        headers={"Authorization": f"Bearer {admin_token}"}
    )
    assert admin_submissions.status_code == 200
    assert len(admin_submissions.json()) > 0
