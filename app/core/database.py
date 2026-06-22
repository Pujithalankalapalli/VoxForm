import logging

from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker, DeclarativeBase

from app.config import settings

logger = logging.getLogger(__name__)

engine = create_engine(
    settings.database_url,
    pool_pre_ping=True,       # verify connection before use
    pool_size=5,
    max_overflow=10,
)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


class Base(DeclarativeBase):
    pass


def get_db():
    """Yield a database session and ensure it is closed after use."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db():
    """Create all tables. Called on app startup."""
    try:
        # Import all models so Base knows about them
        from app.models import form, form_field, form_response, field_value  # noqa: F401
        from app.models import voxform_models  # noqa: F401
        from app.models.user import User  # noqa: F401
        Base.metadata.create_all(bind=engine)
        logger.info("Database tables created/verified OK")
    except Exception as exc:
        logger.error("Database init failed: %s", exc)
        raise
