"""Shared configuration and hardware profiles for the Land GIS Moldova pipeline."""

import os
import sys
from pathlib import Path
from typing import Any, Dict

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

HARDWARE_PROFILES: Dict[str, Dict[str, Any]] = {
    "mac": {
        "device": "mps",
        "ocr_backend": "ocrbox",
        "batch_size": 15,
        "workers": 1,
        "prefetch": 2,
        "omp_threads": 4,
        "use_fp16": False,
    },
    "linux-cuda": {
        "device": "cuda",
        "ocr_backend": "rapidocr",
        "batch_size": 50,
        "workers": 2,
        "prefetch": 4,
        "omp_threads": 4,
        "use_fp16": False,
        "max_windows": 50,
        "fallback_max_windows": 16,
        "wfeat_cache": 800,
        "lg_size": 768,
        "lg_kpts": 1024,
    },
}


def get_profile_name() -> str:
    """Return active hardware profile name ('mac' or 'linux-cuda')."""
    raw = os.environ.get("PF_PROFILE", "").strip().lower()
    if raw in HARDWARE_PROFILES:
        return raw
    return "mac" if sys.platform == "darwin" else "linux-cuda"


def get_hardware_profile() -> Dict[str, Any]:
    """Return tuning parameters for the active hardware profile."""
    name = get_profile_name()
    return {"name": name, **HARDWARE_PROFILES[name]}
