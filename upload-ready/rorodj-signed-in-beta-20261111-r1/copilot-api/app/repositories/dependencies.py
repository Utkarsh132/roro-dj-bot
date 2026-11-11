from app.db.session import SessionLocal
from app.repositories.session_repository import SessionRepository


def get_repository():
    """Unscoped factory is wrapped by authenticated HTTP dependencies."""
    return SessionRepository(SessionLocal)
