"""Integrate Parcel Finder v9 into the Land GIS PostgreSQL/PostGIS pipeline.

Supports two modes:
  - ``--text-only``: fast cadastral-number and GPS extraction from listing text
    (zero photo downloads, zero OCR, zero LightGlue). Marks rows ``v9-text``.
  - Full ``v9`` (default): downloads photos into a temporary directory, runs
    macOS Vision OCR (``ocrbox``) when available, and executes the full v9
    matching cascade (text, photo OCR, GPS, screenshot routes A/A2/B/G,
    satellite route S, and learned DISK+LightGlue route L). Runs in fresh
    subprocesses of ``--batch-size`` listings (default 15) so PyTorch MPS
    memory resets cleanly between batches.

Usage:
  python -m pipeline.find_parcels --text-only [--limit N] [--force]
  python -m pipeline.find_parcels [--limit N] [--batch-size 15] [--force]
  python -m pipeline.find_parcels --ids 1,2,3 [--text-only] [--force]
"""

from __future__ import annotations

import argparse
import ctypes
import gc
import json
import logging
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence

from pipeline import config
from pipeline.db import get_conn, transaction

log = logging.getLogger(__name__)

VALID_SALE_TYPES = ("whole", "several", "portion")
USER_AGENT = "land-gis-pipeline/0.1"
IMAGE_BASE_URL = "https://i.simpalsmedia.com/999.md/BoardImages/900x900/"
BATCH_STATS_PREFIX = "BATCH_STATS:"

_LISTING_SELECT_COLS = """
    id,
    title,
    description,
    photos,
    area_m2,
    ST_Y(pin_geom) AS lat,
    ST_X(pin_geom) AS lon,
    pin_zoom,
    district,
    commune,
    locality,
    location_kind,
    approx_radius_m
"""


def configure_pf_env() -> None:
    """Set Parcel Finder environment defaults from pipeline.config and active hardware profile."""
    prof = config.get_hardware_profile()
    os.environ.setdefault("PF_ORTHO_LOCAL", "1")
    os.environ.setdefault("PF_CACHE", str(config.ORTHO_CACHE_DIR))
    os.environ.setdefault("PF_PARCELS_DB", str(config.PARCELS_SQLITE))
    os.environ.setdefault("PF_L_PREFETCH", str(prof["prefetch"]))
    os.environ.setdefault("PF_DEVICE", str(prof["device"]))
    os.environ.setdefault("PF_OCR_BACKEND", str(prof["ocr_backend"]))
    os.environ.setdefault("PF_USE_FP16", "1" if prof["use_fp16"] else "0")
    os.environ.setdefault("OMP_NUM_THREADS", str(prof["omp_threads"]))
    os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")
    if "workers" in prof:
        os.environ.setdefault("PF_WORKERS", str(prof["workers"]))
    if "max_windows" in prof:
        os.environ.setdefault("PF_L_MAXWIN", str(prof["max_windows"]))
    if "fallback_max_windows" in prof:
        os.environ.setdefault("PF_L_FALLBACK_MAXWIN", str(prof["fallback_max_windows"]))
    if "wfeat_cache" in prof:
        os.environ.setdefault("PF_L_WFEAT_CACHE", str(prof["wfeat_cache"]))
    if "lg_size" in prof:
        os.environ.setdefault("PF_L_SIZE", str(prof["lg_size"]))
    if "lg_kpts" in prof:
        os.environ.setdefault("PF_L_KPTS", str(prof["lg_kpts"]))


_LIBC = None


def _trim_memory() -> None:
    """Collect cyclic garbage and return freed glibc arenas to the OS on Linux.

    Prevents OpenCV / Shapely / RapidOCR / orthophoto tile allocations from
    ballooning worker RSS across long batches on 14-16 GB Linux hosts.
    """
    global _LIBC
    gc.collect()
    if sys.platform.startswith("linux"):
        try:
            if _LIBC is None:
                _LIBC = ctypes.CDLL("libc.so.6")
            _LIBC.malloc_trim(0)
        except Exception:  # noqa: BLE001
            pass


def _load_pf2():
    """Lazily configure env and import pipeline.parcel_finder.pf2."""
    configure_pf_env()
    from pipeline.parcel_finder import pf2 as pf2_mod  # noqa: WPS433

    return pf2_mod


def _resolve_ocrbox() -> Optional[str]:
    """Locate an executable ocrbox binary, or return None if unavailable."""
    candidates = [
        os.environ.get("PF_OCRBOX"),
        str(config.PARCEL_FINDER_DIR / "ocrbox"),
        str(config.PROJECT_ROOT / "research" / "parcel_finder" / "ocrbox"),
    ]
    for path in candidates:
        if path and os.path.isfile(path) and os.access(path, os.X_OK):
            return path
    return None


def build_ad_dict(row: Dict[str, Any], photo_files: Optional[Sequence[str]] = None) -> Dict[str, Any]:
    """Build a Parcel Finder v9 ``ad`` dict from a listing DB row.

    Encodes ``title``, ``description``, and synthetic 999.md ``groups -> controls``
    entries for feature IDs 7 (district), 8 (commune/locality), and 3 (pin) so
    both ``pf2.text_codes`` and ``locality.py`` operate identically to ``eval2.py``.
    """
    lat = row.get("lat")
    lon = row.get("lon")
    pin_zoom = row.get("pin_zoom")
    district = row.get("district")
    commune = row.get("commune")
    locality_name = row.get("locality")
    area_m2 = row.get("area_m2")

    pin = None
    # Ignore previously demoted bogus seller pins (location_kind == 'village')
    # so they don't mislead the matcher or block OCR-sector / Google-Maps pin upgrades.
    if lat is not None and lon is not None and row.get("location_kind") != "village":
        pin = {"lat": float(lat), "lon": float(lon), "zoom": pin_zoom}

    controls: List[Dict[str, Any]] = []
    if district:
        controls.append({"feature": {"id": 7, "value": {"translated": district}}})
    loc_label = commune or locality_name
    if loc_label:
        controls.append({"feature": {"id": 8, "value": {"translated": loc_label}}})
    if pin is not None:
        controls.append({"feature": {"id": 3, "value": pin}})

    text_payload = {
        "title": row.get("title") or "",
        "description": row.get("description") or "",
        "groups": [{"controls": controls}],
    }
    text_json = json.dumps(text_payload, ensure_ascii=False)

    return {
        "id": str(row["id"]),
        "area": float(area_m2) if area_m2 is not None else None,
        "pin": pin,
        "locality": bool(commune or locality_name),
        "text": text_json,
        "files": list(photo_files or []),
        "_approx_radius_m": row.get("approx_radius_m"),
    }


def classify_matches(
    found: Dict[str, Iterable[str]],
    ad_area: Optional[float],
    parcel_areas: Optional[Dict[str, Optional[float]]] = None,
) -> List[Dict[str, str]]:
    """Convert ``{cadastral_code: [method_tags]}`` to DB-ready match dicts.

    Guarantees ``sale_type`` is in ``{'whole', 'several', 'portion'}`` and
    ``method`` is non-empty and at most 32 characters.
    """
    if not found:
        return []

    parcel_areas = parcel_areas or {}
    ad_area_f = float(ad_area) if ad_area is not None else None
    results: List[Dict[str, str]] = []

    for code in sorted(found):
        tags = list(found[code])
        prefixes = sorted({t.split(":")[0] for t in tags if t})
        method = ",".join(prefixes)[:32] if prefixes else "unknown"

        if len(found) > 1 or any(
            t.endswith(":several") or t.endswith(":part-of-several") for t in tags
        ):
            sale_type = "several"
        elif any(t.endswith(":portion") for t in tags):
            sale_type = "portion"
        elif (
            len(found) == 1
            and ad_area_f is not None
            and ad_area_f > 0
            and parcel_areas.get(code) is not None
            and float(parcel_areas[code]) > 0  # type: ignore[arg-type]
            and float(parcel_areas[code]) > max(1.15 * ad_area_f, ad_area_f + 100.0)  # type: ignore[arg-type]
        ):
            sale_type = "portion"
        else:
            sale_type = "whole"

        results.append(
            {
                "cadastral_code": code,
                "method": method,
                "sale_type": sale_type,
            }
        )

    return results


def find_text_and_gps_only(ad: Dict[str, Any], pf2_mod: Any) -> Dict[str, List[str]]:
    """Extract parcel matches strictly from listing text and GPS coordinates."""
    found: Dict[str, set] = {}
    text = ad.get("text", "")
    codes = pf2_mod.text_codes(text)
    if codes:
        for code in pf2_mod.parcel_info(codes):
            found.setdefault(code, set()).add("text")

    for code, kind in pf2_mod.gps_codes(ad, [text]):
        found.setdefault(code, set()).add("GPS:" + kind)

    return {code: sorted(tags) for code, tags in found.items()}


def _photo_url(entry: str) -> Optional[str]:
    entry = (entry or "").strip()
    if not entry:
        return None
    if entry.startswith("http://") or entry.startswith("https://"):
        return entry
    return IMAGE_BASE_URL + entry


def download_photos(
    photo_urls: Optional[Sequence[str]],
    dest_dir: str,
    listing_id: Any,
    max_photos: int = 12,
    timeout: int = 20,
) -> List[str]:
    """Download up to ``max_photos`` listing images to ``dest_dir``."""
    if not photo_urls:
        return []
    os.makedirs(dest_dir, exist_ok=True)
    saved: List[str] = []
    for idx, raw_url in enumerate(photo_urls[:max_photos]):
        url = _photo_url(raw_url)
        if not url:
            continue
        ext = os.path.splitext(url.split("?")[0])[1].lower()
        if ext not in (".jpg", ".jpeg", ".png", ".webp"):
            ext = ".jpg"
        dest_path = os.path.join(dest_dir, f"{listing_id}_{idx:02d}{ext}")
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = resp.read()
            if data:
                with open(dest_path, "wb") as fh:
                    fh.write(data)
                saved.append(dest_path)
        except Exception as exc:  # noqa: BLE001
            log.warning("Photo download failed for listing %s (%s): %s", listing_id, url, exc)
    return saved


_RAPID_OCR_ENGINE = None


def _run_rapidocr(photo_paths: Sequence[str]) -> Dict[str, List[Dict[str, Any]]]:
    """Linux/cross-platform OCR fallback using rapidocr-onnxruntime."""
    global _RAPID_OCR_ENGINE
    try:
        from rapidocr_onnxruntime import RapidOCR  # type: ignore[import-not-found]
    except ImportError:
        log.warning("rapidocr_onnxruntime not installed and no ocrbox binary found; skipping OCR.")
        return {}

    if _RAPID_OCR_ENGINE is None:
        _RAPID_OCR_ENGINE = RapidOCR()

    ocr: Dict[str, List[Dict[str, Any]]] = {}
    for path in photo_paths:
        try:
            result, _ = _RAPID_OCR_ENGINE(path)
            items: List[Dict[str, Any]] = []
            for entry in result or []:
                box, text = entry[0], entry[1]
                xs = [pt[0] for pt in box]
                ys = [pt[1] for pt in box]
                min_x, max_x = float(min(xs)), float(max(xs))
                min_y, max_y = float(min(ys)), float(max(ys))
                items.append(
                    {
                        "text": str(text),
                        "x": min_x,
                        "y": min_y,
                        "w": max(1.0, max_x - min_x),
                        "h": max(1.0, max_y - min_y),
                    }
                )
            ocr[os.path.basename(path)] = items
        except Exception as exc:  # noqa: BLE001
            log.warning("RapidOCR failed on %s: %s", path, exc)
    return ocr


def run_ocr(photo_paths: Sequence[str], batch_size: int = 40) -> Dict[str, List[Dict[str, Any]]]:
    """Run OCR on ``photo_paths`` using profile backend (ocrbox on mac, RapidOCR on linux-cuda)."""
    if not photo_paths:
        return {}
    configure_pf_env()
    backend = os.environ.get("PF_OCR_BACKEND", "").strip().lower()
    ocrbox = _resolve_ocrbox() if backend != "rapidocr" else None
    if not ocrbox:
        return _run_rapidocr(photo_paths)

    ocr: Dict[str, List[Dict[str, Any]]] = {}
    paths = list(photo_paths)
    for idx in range(0, len(paths), batch_size):
        chunk = paths[idx : idx + batch_size]
        try:
            proc = subprocess.run(
                [ocrbox] + chunk,
                capture_output=True,
                text=True,
                check=False,
            )
        except Exception as exc:  # noqa: BLE001
            log.warning("ocrbox invocation failed: %s", exc)
            continue
        if proc.returncode != 0 and proc.stderr:
            log.warning("ocrbox exited %s: %s", proc.returncode, proc.stderr.strip()[:300])
        for line in proc.stdout.splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
                ocr[os.path.basename(obj["path"])] = obj.get("items", [])
            except Exception as exc:  # noqa: BLE001
                log.warning("Failed to parse ocrbox line: %s", exc)
    return ocr


def _default_ensure_parcels():
    try:
        from pipeline.load_parcels import ensure_parcels_loaded  # noqa: WPS433

        return ensure_parcels_loaded
    except ImportError:
        log.warning("pipeline.load_parcels.ensure_parcels_loaded not available; checking parcel table directly.")
        return None


def save_result(
    conn: Any,
    listing_id: Any,
    matches: Sequence[Dict[str, str]],
    has_pin: bool,
    finder_version: str,
    ensure_parcels_fn: Optional[Callable[[Any, Sequence[str]], Any]] = None,
    approx_pin: Optional[Dict[str, Any]] = None,
) -> int:
    """Persist parcel matches and update listing location metadata atomically.

    Returns the number of valid ``listing_parcel`` rows written.
    """
    codes = [m["cadastral_code"] for m in matches]
    if codes:
        loader = ensure_parcels_fn if ensure_parcels_fn is not None else _default_ensure_parcels()
        if loader is not None:
            loader(conn, codes)

    with transaction(conn):
        cur = conn.cursor()
        existing_codes = set()
        if codes:
            cur.execute(
                "SELECT cadastral_code FROM parcel WHERE cadastral_code = ANY(%s)",
                (codes,),
            )
            existing_codes = {r[0] for r in cur.fetchall()}

        missing = [c for c in codes if c not in existing_codes]
        if missing:
            log.warning(
                "Listing %s: skipping %d parcel code(s) missing from parcel table: %s",
                listing_id,
                len(missing),
                ", ".join(sorted(set(missing))),
            )

        valid_matches = [m for m in matches if m["cadastral_code"] in existing_codes]

        cur.execute(
            "DELETE FROM listing_parcel WHERE listing_id = %s AND method <> 'duplicate_group'",
            (listing_id,),
        )

        for match in valid_matches:
            cur.execute(
                """
                INSERT INTO listing_parcel (
                    listing_id, cadastral_code, method, sale_type, finder_version, matched_at
                )
                VALUES (%s, %s, %s, %s, %s, NOW())
                ON CONFLICT (listing_id, cadastral_code) DO UPDATE SET
                    method = EXCLUDED.method,
                    sale_type = EXCLUDED.sale_type,
                    finder_version = EXCLUDED.finder_version,
                    matched_at = NOW()
                """,
                (
                    listing_id,
                    match["cadastral_code"],
                    match["method"],
                    match["sale_type"],
                    finder_version,
                ),
            )

        if valid_matches and all(m["sale_type"] == "portion" for m in valid_matches):
            location_kind = "portion"
        elif valid_matches:
            location_kind = "exact_parcel"
        elif has_pin or approx_pin:
            location_kind = "approximate"
        else:
            location_kind = "village"

        if not valid_matches and approx_pin and (not has_pin or approx_pin.get("override")):
            cur.execute(
                """
                UPDATE listing
                SET location_kind = %s,
                    pin_geom = ST_SetSRID(ST_MakePoint(%s, %s), 4326),
                    approx_radius_m = %s,
                    finder_version = %s,
                    finder_checked_at = NOW()
                WHERE id = %s
                """,
                (
                    location_kind,
                    float(approx_pin["lon"]),
                    float(approx_pin["lat"]),
                    int(approx_pin.get("radius_m", 300)),
                    finder_version,
                    listing_id,
                ),
            )
        else:
            cur.execute(
                """
                UPDATE listing
                SET location_kind = %s,
                    finder_version = %s,
                    finder_checked_at = NOW()
                WHERE id = %s
                """,
                (location_kind, finder_version, listing_id),
            )
        cur.close()

    return len(valid_matches)


def _select_nearby_inactive_ids(conn: Any, finder_version: str) -> List[int]:
    """Select unchecked inactive ads with photos that look like reposts of an unmatched active ad."""
    from pipeline.deduplicate import (
        MAX_AREA_DIFF_RATIO,
        MAX_DISTANCE_M,
        MIN_PHOTO_OVERLAP,
        MIN_TEXT_JACCARD,
        _token_jaccard,
        normalize_tokens,
        photo_basenames,
    )

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT b.id, b.title, b.description, b.photos,
                   a.title, a.description, a.photos
            FROM listing b
            JOIN listing a ON a.active = TRUE
            WHERE b.active = FALSE
              AND (b.finder_version IS NULL OR b.finder_version <> %s)
              AND jsonb_array_length(b.photos) > 0
              AND NOT EXISTS (SELECT 1 FROM listing_parcel lp WHERE lp.listing_id = b.id)
              AND NOT EXISTS (SELECT 1 FROM listing_parcel lp WHERE lp.listing_id = a.id)
              AND a.pin_geom IS NOT NULL AND b.pin_geom IS NOT NULL
              AND ST_DWithin(a.pin_geom, b.pin_geom, 0.006)
              AND ST_DWithin(a.pin_geom::geography, b.pin_geom::geography, %s)
              AND a.area_m2 IS NOT NULL AND b.area_m2 IS NOT NULL
              AND a.area_m2 > 0 AND b.area_m2 > 0
              AND ABS(a.area_m2 - b.area_m2) / GREATEST(a.area_m2, b.area_m2) <= %s
            ORDER BY b.id
            """,
            (finder_version, MAX_DISTANCE_M, MAX_AREA_DIFF_RATIO),
        )
        matched_ids: set[int] = set()
        for b_id, b_title, b_desc, b_photos, a_title, a_desc, a_photos in cur.fetchall():
            if b_id in matched_ids:
                continue
            sim = _token_jaccard(
                normalize_tokens(f"{b_title or ''} {b_desc or ''}"),
                normalize_tokens(f"{a_title or ''} {a_desc or ''}"),
            )
            if sim >= MIN_TEXT_JACCARD:
                matched_ids.add(b_id)
                continue
            if len(photo_basenames(b_photos) & photo_basenames(a_photos)) >= MIN_PHOTO_OVERLAP:
                matched_ids.add(b_id)
        return sorted(matched_ids)


def _select_target_ids(
    conn: Any,
    limit: Optional[int] = None,
    ids: Optional[Sequence[int]] = None,
    text_only: bool = False,
    no_lightglue: bool = False,
    force: bool = False,
) -> List[int]:
    params: List[Any] = []
    if ids is not None:
        sql = "SELECT id FROM listing WHERE id = ANY(%s) ORDER BY id"
        params.append(list(ids))
    elif text_only:
        if force:
            sql = "SELECT id FROM listing WHERE active = TRUE ORDER BY id"
        else:
            sql = (
                "SELECT id FROM listing "
                "WHERE active = TRUE AND finder_version IS NULL "
                "AND NOT EXISTS (SELECT 1 FROM listing_parcel lp WHERE lp.listing_id = listing.id) "
                "ORDER BY id"
            )
    elif no_lightglue:
        if force:
            sql = "SELECT id FROM listing WHERE active = TRUE ORDER BY id"
        else:
            sql = (
                "SELECT id FROM listing "
                "WHERE active = TRUE "
                "AND NOT EXISTS (SELECT 1 FROM listing_parcel lp WHERE lp.listing_id = listing.id) "
                "AND (finder_version IS NULL OR finder_version = %s) "
                "ORDER BY id"
            )
            params.append(f"{config.FINDER_VERSION}-text")
    else:
        if force:
            sql = "SELECT id FROM listing WHERE active = TRUE ORDER BY id"
        else:
            sql = (
                "SELECT id FROM listing "
                "WHERE active = TRUE "
                "AND NOT EXISTS (SELECT 1 FROM listing_parcel lp WHERE lp.listing_id = listing.id) "
                "AND (finder_version IS NULL OR finder_version <> %s) "
                "ORDER BY id"
            )
            params.append(config.FINDER_VERSION)

    with conn.cursor() as cur:
        cur.execute(sql, tuple(params))
        out = [r[0] for r in cur.fetchall()]

    if ids is None and not text_only and not no_lightglue and not force:
        extra = _select_nearby_inactive_ids(conn, config.FINDER_VERSION)
        if extra:
            log.info(
                "Appending %d nearby inactive listing(s) with photos (repost candidates of unmatched active ads).",
                len(extra),
            )
            seen = set(out)
            out.extend(x for x in extra if x not in seen)

    if limit is not None:
        out = out[: int(limit)]
    return out


def _fetch_listings_by_ids(conn: Any, ids: Sequence[int]) -> List[Dict[str, Any]]:
    if not ids:
        return []
    sql = f"SELECT {_LISTING_SELECT_COLS} FROM listing WHERE id = ANY(%s) ORDER BY id"
    with conn.cursor() as cur:
        cur.execute(sql, (list(ids),))
        col_names = [desc[0] for desc in cur.description]
        return [dict(zip(col_names, row)) for row in cur.fetchall()]


def _process_batch(
    conn: Any,
    ids: Sequence[int],
    text_only: bool,
    finder_version: str,
    no_lightglue: bool = False,
) -> Dict[str, int]:
    stats = {"processed": 0, "matched": 0, "unmatched": 0, "parcels_written": 0, "errors": 0}
    if not ids:
        return stats

    if no_lightglue:
        os.environ["PF_L"] = "0"

    pf2_mod = _load_pf2()
    rows = _fetch_listings_by_ids(conn, ids)
    tmp_ctx = None if text_only else tempfile.TemporaryDirectory(prefix="landgis_pf_")
    tmp_dir = tmp_ctx.name if tmp_ctx is not None else None
    t0 = time.monotonic()

    try:
        for row in rows:
            listing_id = row["id"]
            try:
                ad = build_ad_dict(row)
                if text_only:
                    found = find_text_and_gps_only(ad, pf2_mod)
                else:
                    # Short-circuit on explicit text cadastral codes or exact GPS/Google Maps parcel hits.
                    pre = find_text_and_gps_only(ad, pf2_mod)
                    if pre and any(
                        "text" in tags or any(t.startswith("GPS:") for t in tags)
                        for tags in pre.values()
                    ):
                        found = pre
                    else:
                        photos_raw = row.get("photos")
                        if isinstance(photos_raw, str):
                            try:
                                photos_raw = json.loads(photos_raw)
                            except ValueError:
                                photos_raw = []
                        photo_dir = os.path.join(tmp_dir, str(listing_id))  # type: ignore[arg-type]
                        photo_paths = download_photos(photos_raw, photo_dir, listing_id)
                        # Compute 64-bit perceptual dHashes while photos are already on disk
                        if photo_paths:
                            try:
                                from pipeline.photo_hash import compute_dhashes_from_files
                                dhashes = compute_dhashes_from_files(photo_paths, max_photos=3)
                                if dhashes:
                                    with transaction(conn):
                                        with conn.cursor() as cur:
                                            cur.execute(
                                                "UPDATE listing SET photo_dhashes = %s::jsonb WHERE id = %s",
                                                (json.dumps(dhashes), listing_id),
                                            )
                            except Exception:  # noqa: BLE001
                                pass
                        ocr = run_ocr(photo_paths)
                        ad["files"] = photo_paths
                        found = pf2_mod.find_parcels(ad, ocr)
                        if os.path.isdir(photo_dir):
                            shutil.rmtree(photo_dir, ignore_errors=True)

                parcel_areas = pf2_mod.parcel_info(list(found)) if found else {}
                matches = classify_matches(found, ad["area"], parcel_areas)
                row_version = (
                    config.FINDER_VERSION
                    if (no_lightglue and matches)
                    else finder_version
                )
                written = save_result(
                    conn,
                    listing_id,
                    matches,
                    has_pin=(ad["pin"] is not None),
                    finder_version=row_version,
                    approx_pin=ad.get("_approx_pin"),
                )
                stats["processed"] += 1
                if written > 0:
                    stats["matched"] += 1
                    stats["parcels_written"] += written
                else:
                    stats["unmatched"] += 1
                log.info(
                    "processed=%d/%d id=%s matched=%d parcels_written=%d errors=%d elapsed=%.1fs",
                    stats["processed"],
                    len(rows),
                    listing_id,
                    stats["matched"],
                    stats["parcels_written"],
                    stats["errors"],
                    time.monotonic() - t0,
                )
            except Exception as exc:  # noqa: BLE001
                log.exception("Failed processing listing %s: %s", listing_id, exc)
                stats["errors"] += 1
            finally:
                if not text_only:
                    _trim_memory()
    finally:
        if tmp_ctx is not None:
            tmp_ctx.cleanup()

    return stats


def _run_subprocess_batches(
    target_ids: Sequence[int],
    batch_size: int,
    force: bool,
) -> Dict[str, int]:
    """Run full v9 in fresh subprocesses (optionally N parallel workers on CUDA)."""
    import re
    import threading
    from concurrent.futures import ThreadPoolExecutor

    configure_pf_env()
    prof = config.get_hardware_profile()
    workers = max(1, int(os.environ.get("PF_WORKERS", str(prof.get("workers", 1)))))
    totals = {"processed": 0, "matched": 0, "unmatched": 0, "parcels_written": 0, "errors": 0}
    env = os.environ.copy()
    chunks = [list(target_ids[idx : idx + batch_size]) for idx in range(0, len(target_ids), batch_size)]

    if workers == 1 or len(chunks) <= 1:
        for idx, chunk in enumerate(chunks):
            start_i = idx * batch_size
            cmd = [
                sys.executable,
                "-m",
                "pipeline.find_parcels",
                "--worker-batch",
                "--ids",
                ",".join(str(i) for i in chunk),
            ]
            if force:
                cmd.append("--force")

            log.info(
                "Running parcel finder batch %d-%d of %d (%d listings)",
                start_i + 1,
                start_i + len(chunk),
                len(target_ids),
                len(chunk),
            )
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=None,
                text=True,
                env=env,
                bufsize=1,
            )
            batch_stats = None
            assert proc.stdout is not None
            for line in proc.stdout:
                if line.startswith(BATCH_STATS_PREFIX):
                    try:
                        batch_stats = json.loads(line[len(BATCH_STATS_PREFIX) :])
                    except ValueError:
                        pass
                else:
                    sys.stdout.write(line)
                    sys.stdout.flush()
            rc = proc.wait()

            if rc != 0:
                log.error("Batch starting at index %d failed with exit code %d", start_i, rc)
                totals["errors"] += len(chunk) - (batch_stats.get("processed", 0) if batch_stats else 0)
            elif batch_stats:
                for key in totals:
                    totals[key] += int(batch_stats.get(key, 0))
            else:
                totals["errors"] += len(chunk)
        return totals

    # Parallel multi-worker execution: aggregate monotonic progress for the live UI.
    total_n = len(target_ids)
    t0 = time.monotonic()
    lock = threading.Lock()
    prog = {"done": 0, "matched": 0, "parcels_written": 0, "errors": 0}
    proc_re = re.compile(
        r"processed=(\d+)/(\d+)\s+id=(\d+)\s+matched=(\d+)\s+parcels_written=(\d+)\s+errors=(\d+)"
    )

    log.info(
        "Running parcel finder batch 1-%d of %d (%d listings, %d parallel workers)",
        total_n,
        total_n,
        total_n,
        workers,
    )

    failed_ids: List[int] = []

    def run_chunk(chunk_idx: int, chunk: List[int]) -> None:
        cmd = [
            sys.executable,
            "-m",
            "pipeline.find_parcels",
            "--worker-batch",
            "--ids",
            ",".join(str(i) for i in chunk),
        ]
        if force:
            cmd.append("--force")

        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            env=env,
            bufsize=1,
        )
        batch_stats = None
        done_ids: set[int] = set()
        prev_m = prev_p = prev_e = 0
        assert proc.stdout is not None
        for line in proc.stdout:
            if line.startswith(BATCH_STATS_PREFIX):
                try:
                    batch_stats = json.loads(line[len(BATCH_STATS_PREFIX) :])
                except ValueError:
                    pass
                continue
            m = proc_re.search(line)
            if m:
                cur_id = m.group(3)
                try:
                    done_ids.add(int(cur_id))
                except ValueError:
                    pass
                cur_m = int(m.group(4))
                cur_p = int(m.group(5))
                cur_e = int(m.group(6))
                dm, dp, de = cur_m - prev_m, cur_p - prev_p, cur_e - prev_e
                prev_m, prev_p, prev_e = cur_m, cur_p, cur_e
                with lock:
                    prog["done"] += 1
                    prog["matched"] += max(0, dm)
                    prog["parcels_written"] += max(0, dp)
                    prog["errors"] += max(0, de)
                    log.info(
                        "processed=%d/%d id=%s matched=%d parcels_written=%d errors=%d elapsed=%.1fs",
                        prog["done"],
                        total_n,
                        cur_id,
                        prog["matched"],
                        prog["parcels_written"],
                        prog["errors"],
                        time.monotonic() - t0,
                    )
            else:
                with lock:
                    sys.stdout.write(line)
                    sys.stdout.flush()

        rc = proc.wait()
        with lock:
            if rc != 0:
                remaining = [i for i in chunk if i not in done_ids]
                log.error(
                    "Parallel batch %d failed with exit code %d (%d/%d done; queueing %d for sequential retry)",
                    chunk_idx + 1,
                    rc,
                    len(done_ids),
                    len(chunk),
                    len(remaining),
                )
                totals["processed"] += len(done_ids)
                totals["matched"] += prev_m
                totals["unmatched"] += max(0, len(done_ids) - prev_m - prev_e)
                totals["parcels_written"] += prev_p
                totals["errors"] += prev_e
                failed_ids.extend(remaining)
            elif batch_stats:
                for key in totals:
                    totals[key] += int(batch_stats.get(key, 0))
            else:
                totals["errors"] += len(chunk)

    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = [ex.submit(run_chunk, i, c) for i, c in enumerate(chunks)]
        for f in futs:
            f.result()

    # Sequential single-worker fallback retry for any IDs dropped by an OOM/crashed parallel worker.
    if failed_ids:
        log.info(
            "Retrying %d listing(s) from failed parallel batch(es) sequentially (1 worker)...",
            len(failed_ids),
        )
        retry_env = env.copy()
        retry_env["PF_WORKERS"] = "1"
        retry_bs = min(batch_size, 15)
        for idx in range(0, len(failed_ids), retry_bs):
            r_chunk = failed_ids[idx : idx + retry_bs]
            cmd = [
                sys.executable,
                "-m",
                "pipeline.find_parcels",
                "--worker-batch",
                "--ids",
                ",".join(str(i) for i in r_chunk),
            ]
            if force:
                cmd.append("--force")
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                env=retry_env,
                bufsize=1,
            )
            r_stats = None
            assert proc.stdout is not None
            for line in proc.stdout:
                if line.startswith(BATCH_STATS_PREFIX):
                    try:
                        r_stats = json.loads(line[len(BATCH_STATS_PREFIX) :])
                    except ValueError:
                        pass
                else:
                    sys.stdout.write(line)
                    sys.stdout.flush()
            rc = proc.wait()
            if rc != 0:
                log.error("Sequential retry batch failed with exit code %d", rc)
                totals["errors"] += len(r_chunk) - (r_stats.get("processed", 0) if r_stats else 0)
            elif r_stats:
                for key in totals:
                    totals[key] += int(r_stats.get(key, 0))
            else:
                totals["errors"] += len(r_chunk)

    return totals


def run_find_parcels(
    limit: Optional[int] = None,
    ids: Optional[Sequence[int]] = None,
    text_only: bool = False,
    no_lightglue: bool = False,
    batch_size: int = 15,
    force: bool = False,
    worker_batch: bool = False,
) -> Dict[str, int]:
    """Run Parcel Finder v9 across selected listings and return summary stats."""
    if text_only and no_lightglue:
        raise ValueError("text_only and no_lightglue are mutually exclusive")

    configure_pf_env()
    if text_only:
        finder_version = f"{config.FINDER_VERSION}-text"
    elif no_lightglue:
        finder_version = f"{config.FINDER_VERSION}-fast"
    else:
        finder_version = config.FINDER_VERSION

    conn = get_conn()
    try:
        target_ids = _select_target_ids(
            conn,
            limit=limit,
            ids=ids,
            text_only=text_only,
            no_lightglue=no_lightglue,
            force=force,
        )
    finally:
        conn.close()

    if not target_ids:
        log.info(
            "No listings selected for parcel finding (text_only=%s, no_lightglue=%s).",
            text_only,
            no_lightglue,
        )
        return {"processed": 0, "matched": 0, "unmatched": 0, "parcels_written": 0, "errors": 0}

    if not text_only and not no_lightglue and not worker_batch and len(target_ids) > batch_size:
        return _run_subprocess_batches(target_ids, batch_size=batch_size, force=force)

    conn = get_conn()
    try:
        return _process_batch(
            conn,
            target_ids,
            text_only=text_only,
            finder_version=finder_version,
            no_lightglue=no_lightglue,
        )
    finally:
        conn.close()


def _parse_ids(raw: Optional[str]) -> Optional[List[int]]:
    if not raw:
        return None
    out: List[int] = []
    for part in raw.split(","):
        part = part.strip()
        if part:
            out.append(int(part))
    return out


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Run Parcel Finder v9 against listings in Postgres.")
    parser.add_argument("--limit", type=int, default=None, help="Maximum number of listings to process.")
    parser.add_argument("--ids", type=str, default=None, help="Comma-separated listing IDs.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--text-only", action="store_true", help="Only match text cadastral numbers and GPS.")
    mode.add_argument(
        "--no-lightglue",
        action="store_true",
        help="Run text, photo OCR, GPS, e-Cadastru (A/B/G), and SIFT (S) without LightGlue.",
    )
    parser.add_argument("--batch-size", type=int, default=15, help="Listings per subprocess batch in full mode.")
    parser.add_argument("--force", action="store_true", help="Re-process listings even if already checked.")
    parser.add_argument("--worker-batch", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args(argv)

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )

    stats = run_find_parcels(
        limit=args.limit,
        ids=_parse_ids(args.ids),
        text_only=args.text_only,
        no_lightglue=args.no_lightglue,
        batch_size=max(1, args.batch_size),
        force=args.force,
        worker_batch=args.worker_batch,
    )

    if args.worker_batch:
        print(BATCH_STATS_PREFIX + json.dumps(stats), flush=True)
    else:
        print(json.dumps(stats, indent=2), flush=True)
    return 0 if stats["errors"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
