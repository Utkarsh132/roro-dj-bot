from collections.abc import Generator
from pathlib import Path
from sqlalchemy import create_engine, event
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session, sessionmaker
from app.config import get_settings
from app.db import models  # Register tables before initialization.

def build_engine(url: str):
    parsed = make_url(url)
    if parsed.get_backend_name() == "sqlite" and parsed.database not in (None, "", ":memory:"):
        Path(parsed.database).parent.mkdir(parents=True, exist_ok=True)
    engine = create_engine(url, connect_args={"check_same_thread": False, "timeout": 15} if parsed.get_backend_name() == "sqlite" else {})
    if parsed.get_backend_name() == "sqlite":
        @event.listens_for(engine, "connect")
        def configure_sqlite(connection, _record):
            cursor = connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.close()
    return engine

engine = build_engine(get_settings().database_url)
SessionLocal = sessionmaker(bind=engine, expire_on_commit=False)

def init_db() -> None:
    from alembic import command
    from alembic.config import Config

    # The baseline adopts prototype databases in place; later revisions alter
    # their schema. create_all() cannot upgrade existing message tables.
    config = Config(str(Path(__file__).resolve().parents[2] / "alembic.ini"))
    config.attributes["configure_logger"] = False
    with engine.begin() as connection:
        if engine.dialect.name == "sqlite":
            # Hold the SQLite write lock through inspection, DDL and revision
            # stamping so concurrent app workers do not apply the same revision.
            connection.exec_driver_sql("BEGIN IMMEDIATE")
        config.attributes["connection"] = connection
        command.upgrade(config, "head")

def get_db_session() -> Generator[Session, None, None]:
    with SessionLocal() as session:
        yield session

if __name__ == "__main__":
    init_db()
