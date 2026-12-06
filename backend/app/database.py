"""
SQLAlchemy 2.0 engine and session factory for MySQL 8.0.
"""

from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine
from sqlalchemy.orm import sessionmaker
from app.config import settings


def make_sqlite_transactional(sqlite_engine: Engine) -> None:
    """
    SQLAlchemy's documented fix for pysqlite: take BEGIN/SAVEPOINT handling away from the
    driver so begin_nested() (used per row by the CSV import) really rolls back one row.
    Also turns on foreign keys, which SQLite leaves off by default.
    """

    @event.listens_for(sqlite_engine, "connect")
    def _connect(dbapi_connection, _record):
        dbapi_connection.isolation_level = None
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    @event.listens_for(sqlite_engine, "begin")
    def _begin(conn):
        conn.exec_driver_sql("BEGIN")


if settings.DATABASE_URL.startswith("sqlite"):
    engine = create_engine(
        settings.DATABASE_URL,
        connect_args={"check_same_thread": False},
        echo=False,
    )
    make_sqlite_transactional(engine)
else:
    engine = create_engine(
        settings.DATABASE_URL,
        pool_pre_ping=True,
        pool_recycle=3600,
        pool_size=10,
        max_overflow=20,
        echo=False,
    )

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
