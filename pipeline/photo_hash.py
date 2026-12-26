"""Perceptual image hashing (64-bit dHash) for cross-portal duplicate detection.

Every Moldovan real estate portal re-uploads listing photos to its own CDN with
new filenames and watermarks, breaking filename-based overlap. Computing a 64-bit
difference hash (dHash) over the first 3 photos lets ``deduplicate.py`` recognize
identical photos across 999.md, Proimobil, Carpatics, CasaMare, AccesImobil,
Realist, and O'Key Imobil with Hamming distance <= 6.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import logging
import urllib.request
from typing import Any, Iterable, Optional, Sequence

import cv2
import numpy as np

from . import config
from .db import get_conn, transaction

log = logging.getLogger(__name__)

IMAGE_BASE_URL = "https://i.simpalsmedia.com/999.md/BoardImages/900x900/"
USER_AGENT = "land-gis-pipeline/0.1"
MAX_DHASH_HAMMING = 6


def compute_dhash_from_bgr(img: np.ndarray) -> Optional[str]:
    """Compute a 16-hex-char 64-bit difference hash (dHash) from a BGR OpenCV image."""
    if img is None or img.size == 0:
        return None
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) if img.ndim == 3 else img
    # Crop outer 6% border to minimize portal frame/corner watermark variance
    h, w = gray.shape[:2]
    if h >= 64 and w >= 64:
        dy, dx = int(h * 0.06), int(w * 0.06)
        gray = gray[dy : h - dy, dx : w - dx]
    small = cv2.resize(gray, (9, 8), interpolation=cv2.INTER_AREA)
    diff = small[:, 1:] > small[:, :-1]
    bits = 0
    for val in diff.flatten():
        bits = (bits << 1) | int(bool(val))
    return f"{bits:016x}"


def compute_dhash_from_bytes(data: bytes) -> Optional[str]:
    if not data:
        return None
    arr = np.frombuffer(data, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        return None
    return compute_dhash_from_bgr(img)


def compute_dhash_from_file(path: str) -> Optional[str]:
    img = cv2.imread(path)
    if img is None:
        return None
    return compute_dhash_from_bgr(img)


def compute_dhashes_from_files(paths: Sequence[str], max_photos: int = 3) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for p in paths[:max_photos]:
        h = compute_dhash_from_file(p)
        if h and h not in seen:
            seen.add(h)
            out.append(h)
    return out


def hamming_hex(a: str, b: str) -> int:
    try:
        return bin(int(a, 16) ^ int(b, 16)).count("1")
    except ValueError:
        return 64


def has_dhash_match(
    hashes_a: Iterable[str],
    hashes_b: Iterable[str],
    max_dist: int = MAX_DHASH_HAMMING,
) -> bool:
    for ha in hashes_a:
        for hb in hashes_b:
            if hamming_hex(ha, hb) <= max_dist:
                return True
    return False


def ensure_dhash_schema(conn: Any) -> None:
    with conn.cursor() as cur:
        cur.execute("ALTER TABLE listing ADD COLUMN IF NOT EXISTS photo_dhashes JSONB;")


def _resolve_url(entry: str) -> Optional[str]:
    entry = (entry or "").strip()
    if not entry:
        return None
    if entry.startswith(("http://", "https://")):
        return entry
    return IMAGE_BASE_URL + entry


def _hash_listing_photos(
    listing_id: int,
    photos: Any,
    max_photos: int = 3,
    timeout: int = 10,
) -> tuple[int, list[str]]:
    if isinstance(photos, str):
        try:
            photos = json.loads(photos)
        except ValueError:
            photos = []
    if not isinstance(photos, list):
        return listing_id, []
    out: list[str] = []
    seen: set[str] = set()
    for raw in photos[:max_photos]:
        if not isinstance(raw, str):
            continue
        url = _resolve_url(raw)
        if not url:
            continue
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = resp.read(2_500_000)
            h = compute_dhash_from_bytes(data)
            if h and h not in seen:
                seen.add(h)
                out.append(h)
        except Exception:  # noqa: BLE001
            continue
    return listing_id, out


def backfill_active_dhashes(
    conn: Any,
    *,
    limit: Optional[int] = None,
    workers: int = 12,
    portals: Optional[Sequence[str]] = None,
    include_matched_inactive: bool = True,
) -> dict[str, int]:
    """Download and hash the first 3 photos for active (and matched inactive) listings missing ``photo_dhashes``."""
    ensure_dhash_schema(conn)
    params: list[Any] = []
    portal_sql = ""
    if portals:
        portal_sql = " AND portal = ANY(%s)"
        params.append(list(portals))

    scope_sql = (
        "(active = TRUE OR EXISTS (SELECT 1 FROM listing_parcel lp WHERE lp.listing_id = listing.id))"
        if include_matched_inactive
        else "active = TRUE"
    )

    with conn.cursor() as cur:
        cur.execute(
            f"""
            SELECT id, photos
            FROM listing
            WHERE {scope_sql}
              AND photo_dhashes IS NULL
              AND jsonb_array_length(COALESCE(photos, '[]'::jsonb)) > 0
              {portal_sql}
            ORDER BY
              CASE WHEN active = TRUE AND portal <> '999' THEN 0
                   WHEN active = TRUE THEN 1
                   ELSE 2 END,
              id DESC
            """,
            tuple(params),
        )
        rows = cur.fetchall()

    if limit:
        rows = rows[:limit]
    if not rows:
        return {"processed": 0, "hashed": 0}

    hashed = 0
    batch: list[tuple[str, int]] = []
    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        futs = [pool.submit(_hash_listing_photos, int(lid), photos) for lid, photos in rows]
        for idx, fut in enumerate(as_completed(futs), 1):
            lid, hashes = fut.result()
            batch.append((json.dumps(hashes), lid))
            if hashes:
                hashed += 1
            if len(batch) >= 100:
                with transaction(conn):
                    with conn.cursor() as cur:
                        cur.executemany(
                            "UPDATE listing SET photo_dhashes = %s::jsonb WHERE id = %s",
                            batch,
                        )
                batch.clear()
                if idx % 500 == 0:
                    log.info("dHash backfill progress: %d/%d (hashed=%d)", idx, len(rows), hashed)

    if batch:
        with transaction(conn):
            with conn.cursor() as cur:
                cur.executemany(
                    "UPDATE listing SET photo_dhashes = %s::jsonb WHERE id = %s",
                    batch,
                )

    return {"processed": len(rows), "hashed": hashed}


def main() -> None:
    import argparse

    parser = argparse.ArgumentParser(description="Backfill 64-bit photo dHashes for cross-portal dedup.")
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--workers", type=int, default=12)
    parser.add_argument("--portals", nargs="*", default=None)
    args = parser.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    conn = get_conn(config.DATABASE_URL)
    try:
        stats = backfill_active_dhashes(conn, limit=args.limit, workers=args.workers, portals=args.portals)
        log.info("dHash backfill complete: %s", stats)
        print(stats)
    finally:
        conn.close()


if __name__ == "__main__":
    main()
