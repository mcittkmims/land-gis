"""Cached AI-agent verifier for borderline duplicate land listings.

Calls the local Antigravity CLI (``agy``) in headless structured-JSON mode using
``Gemini Helium (Medium)`` (benchmarked at 100% precision / 0 false positives on
hard Moldovan real-estate negatives) to judge ONLY narrow borderline candidate
pairs that deterministic rules cannot safely resolve on their own:

  - price-per-ar vs. total-price pairs
  - moderate price drift (10-35%) with strong text or proximity
  - cross-language (Romanian <-> Russian) rewrites
  - moderate text overlap / very close approximate pins

Design invariants:
  - Every verdict (``same_plot``, ``different_plot``, ``uncertain``) is cached
    permanently in ``dedup_ai_verdict`` keyed by ``(listing_a, listing_b)`` and
    both listings' content hashes, so unchanged pairs are NEVER re-sent.
  - Fail-open offline policy: if ``agy`` is missing, unauthenticated, offline,
    times out, or hits quota, nothing is written to the cache for unverified
    pairs — those ads simply stay unmatched and the pipeline exits cleanly.
  - Hard factual vetoes (conflicting direct parcels, conflicting listing-specific
    URLs, incompatible sale types) are enforced both before calling the agent
    and again inside ``pipeline.deduplicate`` when applying cached verdicts.
"""

from __future__ import annotations

import argparse
from collections import defaultdict
import concurrent.futures
import json
import logging
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from typing import Any, Optional

from . import clean_data, config, deduplicate as dedup
from .db import get_conn, transaction
from .deduplicate import listing_ai_hash

log = logging.getLogger(__name__)

DEFAULT_AI_MODEL = os.environ.get("LANDGIS_AI_DEDUP_MODEL", "Gemini Helium (Medium)")
DEFAULT_BATCH_SIZE = 15
DEFAULT_MAX_PAIRS = 60
DEFAULT_TIMEOUT_SEC = 120

_CYRILLIC_RE = re.compile(r"[а-яА-ЯёЁ]{3,}")

_CREATE_TABLE_SQL = """
CREATE TABLE IF NOT EXISTS dedup_ai_verdict (
    listing_a   INTEGER NOT NULL REFERENCES listing(id) ON DELETE CASCADE,
    listing_b   INTEGER NOT NULL REFERENCES listing(id) ON DELETE CASCADE,
    hash_a      TEXT NOT NULL,
    hash_b      TEXT NOT NULL,
    verdict     TEXT NOT NULL CHECK (verdict IN ('same_plot', 'different_plot', 'uncertain')),
    reason      TEXT NOT NULL DEFAULT '',
    model       TEXT NOT NULL,
    verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (listing_a, listing_b),
    CHECK (listing_a < listing_b)
)
"""

_VERDICT_SCHEMA = {
    "type": "object",
    "properties": {
        "verdicts": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "pair_id": {"type": "string"},
                    "verdict": {
                        "type": "string",
                        "enum": ["same_plot", "different_plot", "uncertain"],
                    },
                    "reason": {"type": "string"},
                },
                "required": ["pair_id", "verdict", "reason"],
            },
        }
    },
    "required": ["verdicts"],
}

_PROMPT_PREFIX = (
    "You are a strict real-estate deduplication verifier for Moldova land-for-sale ads.\n"
    "For each candidate pair below, decide whether Listing A and Listing B are selling the EXACT SAME land plot.\n\n"
    "STRICT RULES (false positives are MUCH worse than false negatives):\n"
    "1. Return 'different_plot' if streets, sectors, villages, sub-areas, or exact plot areas clearly conflict "
    "(e.g. Buiucani str. Porumbrele != Botanica str. Nuferilor; Durlesti != Bacioi; 4.8 ari != 5.5 ari; "
    "agency template reused on two different streets).\n"
    "2. Return 'same_plot' ONLY when concrete, specific evidence proves both ads describe the SAME plot "
    "(e.g. matching street + number, matching phone + same address/features across RO/RU translation, "
    "identical unique description with price-per-ar vs total price, or identical unique agency social/listing "
    "details + exact same plot facts).\n"
    "3. Return 'uncertain' whenever both ads are generic or lack enough concrete shared evidence to be >98% sure.\n"
    "4. Keep 'reason' concise (under 15 words).\n\n"
    "CANDIDATE PAIRS (JSON):\n"
)


def ensure_ai_verdict_table(conn: Any) -> None:
    """Create ``dedup_ai_verdict`` if it does not already exist."""
    with conn.cursor() as cur:
        cur.execute(_CREATE_TABLE_SQL)


def resolve_agy_bin(explicit: Optional[str] = None) -> Optional[str]:
    """Locate the ``agy`` CLI binary, or return ``None`` if unavailable."""
    candidates = [
        explicit,
        os.environ.get("AGY_BIN"),
        shutil.which("agy"),
        str(Path.home() / ".local" / "bin" / "agy"),
        "/usr/local/bin/agy",
    ]
    for cand in candidates:
        if cand and Path(cand).is_file() and os.access(cand, os.X_OK):
            return str(cand)
    return None


def find_borderline_candidates(
    conn: Any,
    *,
    max_pairs: int = DEFAULT_MAX_PAIRS,
) -> tuple[list[dict[str, Any]], int]:
    """Return ``(uncached_candidates, already_cached_count)`` for active ungrouped pairs.

    Pairs are prioritized so the highest-value categories (``per_ar``, ``cross_lang``,
    ``med_text_or_nearby``, ``price_drift``) are checked first within ``max_pairs``.
    """
    ensure_ai_verdict_table(conn)
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT l.id, l.portal, l.title, l.description,
                   l.area_m2, l.price, l.currency, l.location_kind,
                   l.commune, l.street_name,
                   ST_Y(l.pin_geom) AS lat, ST_X(l.pin_geom) AS lon,
                   dgm.group_id
            FROM listing l
            LEFT JOIN duplicate_group_member dgm ON dgm.listing_id = l.id
            WHERE l.active = TRUE
            ORDER BY l.id
            """
        )
        rows = cur.fetchall()

        cur.execute(
            """
            SELECT lp.listing_id, lp.cadastral_code, lp.sale_type
            FROM listing_parcel lp
            JOIN listing l ON l.id = lp.listing_id
            WHERE l.active = TRUE
              AND NOT (lp.method = ANY(%s))
            """,
            (list(dedup.PROPAGATION_METHODS),),
        )
        direct_map: dict[int, dict[str, str]] = defaultdict(dict)
        for lid, code, st in cur.fetchall():
            direct_map[lid][code] = st

        cur.execute(
            """
            SELECT listing_a, listing_b, hash_a, hash_b
            FROM dedup_ai_verdict
            """
        )
        cached_hashes: dict[tuple[int, int], tuple[str, str]] = {
            (int(a), int(b)): (str(ha), str(hb)) for a, b, ha, hb in cur.fetchall()
        }

    items: list[dict[str, Any]] = []
    for (
        lid,
        portal,
        title,
        desc,
        area_m2,
        price,
        currency,
        loc_kind,
        commune,
        street_name,
        lat,
        lon,
        gid,
    ) in rows:
        area_f = float(area_m2) if area_m2 is not None and float(area_m2) > 0 else None
        price_f = float(price) if price is not None and float(price) > 0 else None
        fc = clean_data._fold_admin(commune) or ""
        if not (fc and area_f and price_f and currency):
            continue
        desc_s = (desc or "").strip()
        cbody = dedup.strip_boilerplate(desc_s)
        ctoks = set(dedup._TOKEN_RE.findall(cbody)) if cbody else set()
        items.append(
            {
                "id": int(lid),
                "portal": portal,
                "title": (title or "").strip(),
                "desc": desc_s[:700],
                "area": area_f,
                "price": price_f,
                "cur": currency,
                "kind": loc_kind,
                "comm": commune or "",
                "fc": fc,
                "street": street_name,
                "lat": float(lat) if lat is not None else None,
                "lon": float(lon) if lon is not None else None,
                "gid": int(gid) if gid is not None else None,
                "ctoks": ctoks,
                "has_cyr": bool(_CYRILLIC_RE.search(f"{title or ''} {desc_s}")),
                "surls": dedup.extract_specific_listing_urls(desc_s),
                "direct": direct_map.get(int(lid), {}),
                "ai_hash": listing_ai_hash(
                    title, desc_s, area_f, price_f, currency, commune, street_name
                ),
            }
        )

    by_comm: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for it in items:
        by_comm[it["fc"]].append(it)

    buckets: dict[str, list[dict[str, Any]]] = {
        "per_ar": [],
        "cross_lang": [],
        "med_text_or_nearby": [],
        "price_drift": [],
    }
    seen_group_pairs: set[tuple[int, int]] = set()
    already_cached = 0

    for _fc, lst in by_comm.items():
        if len(lst) < 2:
            continue
        lst.sort(key=lambda x: x["area"])
        n = len(lst)
        for i in range(n):
            a = lst[i]
            for j in range(i + 1, n):
                b = lst[j]
                if b["area"] > a["area"] * 1.055:
                    break
                if a["gid"] is not None and a["gid"] == b["gid"]:
                    continue
                if a["cur"] != b["cur"]:
                    continue
                # Skip if both descriptions are empty — nothing concrete for an AI to verify
                if not a["desc"] and not b["desc"]:
                    continue
                # Hard factual vetoes
                if a["direct"] and b["direct"]:
                    if frozenset(a["direct"].keys()) != frozenset(b["direct"].keys()):
                        continue
                    if not dedup._sale_types_compatible(
                        a["direct"], b["direct"], a["area"], b["area"]
                    ):
                        continue
                if dedup.has_conflicting_listing_url(a["surls"], b["surls"]):
                    continue

                gk_a = a["gid"] if a["gid"] is not None else -a["id"]
                gk_b = b["gid"] if b["gid"] is not None else -b["id"]
                gkey = (min(gk_a, gk_b), max(gk_a, gk_b))
                if gkey in seen_group_pairs:
                    continue

                pdiff = abs(a["price"] - b["price"]) / max(a["price"], b["price"])
                ari = a["area"] / 100.0
                per_ar = (ari >= 2.0) and (
                    abs(a["price"] * ari - b["price"]) / max(b["price"], 1.0) <= 0.12
                    or abs(b["price"] * ari - a["price"]) / max(a["price"], 1.0) <= 0.12
                )
                jacc = dedup._token_jaccard(a["ctoks"], b["ctoks"])
                dist_m: Optional[int] = None
                if a["lat"] is not None and b["lat"] is not None and a["lon"] is not None and b["lon"] is not None:
                    dist_m = int(
                        (
                            ((a["lat"] - b["lat"]) * 111_170.0) ** 2
                            + ((a["lon"] - b["lon"]) * 111_320.0 * 0.68) ** 2
                        )
                        ** 0.5
                    )

                cat: Optional[str] = None
                if per_ar and (jacc >= 0.35 or (dist_m is not None and dist_m <= 500)):
                    cat = "per_ar"
                elif pdiff <= 0.10 and (a["has_cyr"] != b["has_cyr"]) and (dist_m is None or dist_m <= 600):
                    cat = "cross_lang"
                elif pdiff <= 0.10 and (0.35 <= jacc < 0.88 or (dist_m is not None and dist_m <= 150)):
                    cat = "med_text_or_nearby"
                elif 0.10 < pdiff <= 0.35 and (jacc >= 0.45 or (dist_m is not None and dist_m <= 200)):
                    cat = "price_drift"

                if cat is None:
                    continue
                seen_group_pairs.add(gkey)

                lo, hi = (a, b) if a["id"] < b["id"] else (b, a)
                if cached_hashes.get((lo["id"], hi["id"])) == (lo["ai_hash"], hi["ai_hash"]):
                    already_cached += 1
                    continue

                buckets[cat].append(
                    {
                        "pair_id": f"{lo['id']}_{hi['id']}",
                        "listing_a": lo["id"],
                        "listing_b": hi["id"],
                        "hash_a": lo["ai_hash"],
                        "hash_b": hi["ai_hash"],
                        "cat": cat,
                        "dist_m": dist_m,
                        "a": {
                            "id": lo["id"],
                            "portal": lo["portal"],
                            "title": lo["title"],
                            "desc": lo["desc"],
                            "area": lo["area"],
                            "price": lo["price"],
                            "cur": lo["cur"],
                            "comm": lo["comm"],
                            "street": lo["street"],
                        },
                        "b": {
                            "id": hi["id"],
                            "portal": hi["portal"],
                            "title": hi["title"],
                            "desc": hi["desc"],
                            "area": hi["area"],
                            "price": hi["price"],
                            "cur": hi["cur"],
                            "comm": hi["comm"],
                            "street": hi["street"],
                        },
                    }
                )

    ordered: list[dict[str, Any]] = []
    for cat in ("per_ar", "cross_lang", "med_text_or_nearby", "price_drift"):
        ordered.extend(buckets[cat])
    if max_pairs > 0:
        ordered = ordered[:max_pairs]
    return ordered, already_cached


def verify_batch_with_agy(
    batch: list[dict[str, Any]],
    *,
    model: str = DEFAULT_AI_MODEL,
    agy_bin: Optional[str] = None,
    timeout_sec: int = DEFAULT_TIMEOUT_SEC,
) -> Optional[dict[str, tuple[str, str]]]:
    """Send one batch of borderline pairs to ``agy`` CLI and parse structured verdicts.

    Returns ``None`` when the agent is unavailable, unauthenticated, timed out, or
    returns invalid output — signaling fail-open (leave pairs unmatched & uncached).
    """
    exe = resolve_agy_bin(agy_bin)
    if not exe:
        log.warning("AI dedup skipped: 'agy' CLI binary not found (agent offline).")
        return None
    if not batch:
        return {}

    prompt_items = [
        {
            "pair_id": item["pair_id"],
            "cat": item["cat"],
            "dist_m": item["dist_m"],
            "a": item["a"],
            "b": item["b"],
        }
        for item in batch
    ]
    prompt = _PROMPT_PREFIX + json.dumps(prompt_items, ensure_ascii=False)
    cmd = [
        exe,
        "--disable-slash-commands",
        "--model",
        model,
        "--print-timeout",
        f"{timeout_sec}s",
        "--output-format",
        "json",
        "--json-schema",
        json.dumps(_VERDICT_SCHEMA),
        f"-p={prompt}",
    ]
    try:
        proc = subprocess.run(
            cmd,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=timeout_sec + 20,
            check=False,
        )
    except subprocess.TimeoutExpired:
        log.warning(
            "AI dedup agent offline/timed out after %ds; leaving pairs unmatched.",
            timeout_sec + 20,
        )
        return None
    except OSError as exc:
        log.warning("AI dedup agent unavailable (%s); leaving pairs unmatched.", exc)
        return None

    if proc.returncode != 0:
        err_snip = (proc.stderr or proc.stdout or "").strip().splitlines()
        msg = err_snip[-1] if err_snip else f"exit code {proc.returncode}"
        log.warning("AI dedup agent unavailable (%s); leaving pairs unmatched.", msg)
        return None

    try:
        payload = json.loads(proc.stdout)
    except ValueError as exc:
        log.warning("AI dedup returned invalid JSON (%s); leaving pairs unmatched.", exc)
        return None

    if str(payload.get("status", "")).upper() != "SUCCESS":
        log.warning(
            "AI dedup agent error (%s); leaving pairs unmatched.",
            payload.get("error") or payload.get("status"),
        )
        return None

    structured = payload.get("structured_output")
    if not isinstance(structured, dict) or not isinstance(structured.get("verdicts"), list):
        log.warning("AI dedup missing structured_output.verdicts; leaving pairs unmatched.")
        return None

    valid_ids = {item["pair_id"] for item in batch}
    parsed: dict[str, tuple[str, str]] = {}
    for entry in structured["verdicts"]:
        if not isinstance(entry, dict):
            continue
        pid = str(entry.get("pair_id") or "")
        verdict = str(entry.get("verdict") or "")
        reason = " ".join(str(entry.get("reason") or "").split())[:200]
        if pid in valid_ids and verdict in ("same_plot", "different_plot", "uncertain"):
            parsed[pid] = (verdict, reason)
    return parsed


def verify_borderline_pairs(
    conn: Any,
    *,
    model: str = DEFAULT_AI_MODEL,
    batch_size: int = DEFAULT_BATCH_SIZE,
    max_pairs: int = DEFAULT_MAX_PAIRS,
    workers: int = 1,
    agy_bin: Optional[str] = None,
    timeout_sec: int = DEFAULT_TIMEOUT_SEC,
    dry_run: bool = False,
) -> dict[str, int]:
    """Verify uncached borderline duplicate pairs using ``agy`` CLI and cache verdicts.

    If ``agy`` is offline or unauthenticated, stops cleanly without caching
    failures so unverified pairs simply remain unmatched until the agent is online.
    """
    stats = {
        "candidates": 0,
        "already_cached": 0,
        "checked": 0,
        "same_plot": 0,
        "different_plot": 0,
        "uncertain": 0,
        "agent_offline": 0,
    }

    with transaction(conn):
        ensure_ai_verdict_table(conn)

    candidates, already_cached = find_borderline_candidates(conn, max_pairs=max_pairs)
    stats["candidates"] = len(candidates)
    stats["already_cached"] = already_cached
    if not candidates:
        return stats

    exe = resolve_agy_bin(agy_bin)
    if not exe:
        log.warning("AI dedup agent offline ('agy' not found); %d candidates left unmatched.", len(candidates))
        stats["agent_offline"] = 1
        return stats

    bs = max(1, int(batch_size))
    batches = [candidates[i : i + bs] for i in range(0, len(candidates), bs)]
    n_workers = max(1, int(workers))

    def _commit_batch(batch: list[dict[str, Any]], verdicts: dict[str, tuple[str, str]]) -> None:
        to_upsert: list[tuple[Any, ...]] = []
        for item in batch:
            res = verdicts.get(item["pair_id"])
            if res is None:
                continue
            verdict, reason = res
            stats["checked"] += 1
            stats[verdict] += 1
            to_upsert.append(
                (
                    item["listing_a"],
                    item["listing_b"],
                    item["hash_a"],
                    item["hash_b"],
                    verdict,
                    reason,
                    model,
                )
            )
        if to_upsert and not dry_run:
            with transaction(conn):
                with conn.cursor() as cur:
                    cur.executemany(
                        """
                        INSERT INTO dedup_ai_verdict (
                            listing_a, listing_b, hash_a, hash_b, verdict, reason, model, verified_at
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, NOW())
                        ON CONFLICT (listing_a, listing_b) DO UPDATE SET
                            hash_a = EXCLUDED.hash_a,
                            hash_b = EXCLUDED.hash_b,
                            verdict = EXCLUDED.verdict,
                            reason = EXCLUDED.reason,
                            model = EXCLUDED.model,
                            verified_at = NOW()
                        """,
                        to_upsert,
                    )

    if n_workers == 1:
        for bidx, batch in enumerate(batches, 1):
            verdicts = verify_batch_with_agy(
                batch, model=model, agy_bin=exe, timeout_sec=timeout_sec
            )
            if verdicts is None:
                stats["agent_offline"] = 1
                break
            _commit_batch(batch, verdicts)
            log.info(
                "ai_dedup batch=%d/%d checked=%d/%d same=%d diff=%d unc=%d",
                bidx,
                len(batches),
                stats["checked"],
                len(candidates),
                stats["same_plot"],
                stats["different_plot"],
                stats["uncertain"],
            )
    else:
        # Process in waves of n_workers so if the agent goes offline/hits quota we stop early
        done_batches = 0
        for wave_start in range(0, len(batches), n_workers):
            wave = batches[wave_start : wave_start + n_workers]
            with concurrent.futures.ThreadPoolExecutor(max_workers=len(wave)) as ex:
                wave_results = list(
                    ex.map(
                        lambda b: verify_batch_with_agy(
                            b, model=model, agy_bin=exe, timeout_sec=timeout_sec
                        ),
                        wave,
                    )
                )
            wave_failed = False
            for batch, verdicts in zip(wave, wave_results):
                done_batches += 1
                if verdicts is None:
                    wave_failed = True
                    continue
                _commit_batch(batch, verdicts)
            log.info(
                "ai_dedup batch=%d/%d checked=%d/%d same=%d diff=%d unc=%d",
                done_batches,
                len(batches),
                stats["checked"],
                len(candidates),
                stats["same_plot"],
                stats["different_plot"],
                stats["uncertain"],
            )
            if wave_failed:
                stats["agent_offline"] = 1
                break

    return stats


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Verify uncached borderline duplicate pairs via agy CLI and cache verdicts."
    )
    parser.add_argument("--dsn", default=config.DATABASE_URL, help="PostgreSQL connection string.")
    parser.add_argument("--model", default=DEFAULT_AI_MODEL, help="agy --model value.")
    parser.add_argument("--batch-size", type=int, default=DEFAULT_BATCH_SIZE)
    parser.add_argument("--max-pairs", type=int, default=DEFAULT_MAX_PAIRS)
    parser.add_argument("--workers", type=int, default=1, help="Parallel agy batch workers (default: 1).")
    parser.add_argument("--agy-bin", default=None, help="Explicit path to agy binary.")
    parser.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT_SEC)
    parser.add_argument("--dry-run", action="store_true", help="Do not write verdicts to Postgres.")
    args = parser.parse_args(argv)

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )

    conn = get_conn(args.dsn)
    try:
        stats = verify_borderline_pairs(
            conn,
            model=args.model,
            batch_size=args.batch_size,
            max_pairs=args.max_pairs,
            workers=args.workers,
            agy_bin=args.agy_bin,
            timeout_sec=args.timeout,
            dry_run=args.dry_run,
        )
    finally:
        conn.close()

    print(json.dumps(stats, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
