"""Pipeline wrapper around the raw land-listing collector."""

from __future__ import annotations

import argparse
from pathlib import Path
from typing import Iterable, Optional, Tuple

from . import config
from .collector.core import run as _run_collector
from .collector.sources import SOURCES


def _positive(value: str) -> int:
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("must be at least 1")
    return number


def _nonnegative(value: str) -> float:
    number = float(value)
    if not 0 <= number < float("inf"):
        raise argparse.ArgumentTypeError("must be a finite nonnegative number")
    return number


def collect(
    sources: Optional[Iterable[str]] = None,
    output: Optional[Path] = None,
    details: str = "all",
    max_pages: Optional[int] = None,
    max_details: Optional[int] = None,
    delay: float = 0.5,
    timeout: int = 40,
    retries: int = 3,
) -> Tuple[Path, dict]:
    """Run raw listing collection and return (snapshot_root, state)."""
    target_output = Path(output) if output is not None else config.RAW_DATA_DIR
    names = list(dict.fromkeys(sources)) if sources else list(SOURCES)
    return _run_collector(
        output=target_output,
        names=names,
        delay=delay,
        timeout=timeout,
        retries=retries,
        max_pages=max_pages,
        max_details=max_details,
        details=details,
    )


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "--sources",
        nargs="+",
        choices=list(SOURCES),
        default=list(SOURCES),
        help="sources to collect (default: all eight)",
    )
    p.add_argument(
        "--output",
        type=Path,
        default=config.RAW_DATA_DIR,
        help="archive root (default: configured RAW_DATA_DIR)",
    )
    p.add_argument(
        "--details",
        choices=("all", "html", "none"),
        default="all",
        help="all: fetch every detail; html: only HTML sites; none: search responses only",
    )
    p.add_argument(
        "--max-pages",
        type=_positive,
        help="testing limit per source; marks truncated runs partial",
    )
    p.add_argument(
        "--max-details",
        type=_positive,
        help="testing limit per source; marks truncated runs partial",
    )
    p.add_argument(
        "--delay",
        type=_nonnegative,
        default=0.5,
        help="minimum seconds between requests (default: 0.5)",
    )
    p.add_argument(
        "--timeout",
        type=_positive,
        default=40,
        help="HTTP timeout in seconds (default: 40)",
    )
    p.add_argument(
        "--retries",
        type=int,
        choices=range(0, 11),
        default=3,
        help="retries for transient failures (default: 3)",
    )
    return p


def main(argv: Optional[list[str]] = None) -> int:
    p = build_parser()
    args = p.parse_args(argv)
    try:
        root, state = collect(
            sources=args.sources,
            output=args.output,
            details=args.details,
            max_pages=args.max_pages,
            max_details=args.max_details,
            delay=args.delay,
            timeout=args.timeout,
            retries=args.retries,
        )
    except KeyboardInterrupt:
        print("Interrupted. Saved responses and manifests remain on disk.")
        return 130
    except (OSError, RuntimeError) as exc:
        p.exit(1, str(exc) + "\n")
    print("%s: %s" % (state["status"].upper(), root))
    return {"complete": 0, "failed": 1, "partial": 2}[state["status"]]


if __name__ == "__main__":
    raise SystemExit(main())
