from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models.user import User
from app.utils.security import create_token, hash_password, validate_password_strength, verify_password


def register_user(db: Session, email: str, password: str, name: str = "") -> User:
    validate_password_strength(password)

    existing = db.query(User).filter(User.email == email).first()
    if existing:
        raise HTTPException(409, "Email already registered")

    hashed = hash_password(password)
    user = User(email=email, password=hashed, name=name, role="user")
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def login_user(db: Session, email: str, password: str) -> str:
    user = db.query(User).filter(User.email == email).first()
    if not user:
        raise HTTPException(401, "Invalid credentials")

    if not verify_password(password, user.password):
        raise HTTPException(401, "Invalid credentials")

    return create_token({"user_id": user.id, "role": user.role, "name": user.name})
