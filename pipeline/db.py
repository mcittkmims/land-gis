"""PostgreSQL + PostGIS connection helpers for the pipeline."""

from contextlib import contextmanager
import psycopg2

from . import config


def get_conn(dsn=None):
    """Open a new psycopg2 connection using the configured DATABASE_URL."""
    return psycopg2.connect(dsn or config.DATABASE_URL)


@contextmanager
def transaction(conn):
    """Commit on clean exit, roll back on exception."""
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
