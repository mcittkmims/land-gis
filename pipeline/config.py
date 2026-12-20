"""Shared configuration for the Land GIS Moldova pipeline."""

import os
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent

DATABASE_URL = os.environ.get(
    "DATABASE_URL",
    "postgresql://landgis:landgis@localhost:5432/landgis",
)
RAW_DATA_DIR = Path(
    os.environ.get(
        "RAW_DATA_DIR",
        "/Users/avremere/Documents/teza/land_data/data/raw",
    )
)
PARCELS_SQLITE = Path(
    os.environ.get(
        "PF_PARCELS_DB",
        str(PROJECT_ROOT / "research" / "parcel_finder" / "parcels.sqlite"),
    )
)
ORTHO_CACHE_DIR = Path(
    os.environ.get(
        "PF_CACHE",
        str(PROJECT_ROOT / "research" / "parcel_finder" / "cache"),
    )
)
PARCEL_FINDER_DIR = Path(
    os.environ.get(
        "PARCEL_FINDER_DIR",
        str(PROJECT_ROOT / "pipeline" / "parcel_finder"),
    )
)

FINDER_VERSION = "v9"
PARCEL_SNAPSHOT_DATE = "2026-01-01"
