#!/usr/bin/env python3
"""Collect raw land listings from the eight documented Moldovan websites."""

import argparse
from pathlib import Path
from .core import run
from .sources import SOURCES


def positive(value):
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("must be at least 1")
    return number


def nonnegative(value):
    number = float(value)
    if not 0 <= number < float("inf"):
        raise argparse.ArgumentTypeError("must be a finite nonnegative number")
    return number


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--sources", nargs="+", choices=list(SOURCES), default=list(SOURCES),
                   help="sources to collect (default: all eight)")
    p.add_argument("--output", type=Path, default=Path(__file__).resolve().parent / "data" / "raw",
                   help="archive root (default: data/raw beside this script)")
    p.add_argument("--details", choices=("all", "html", "none"), default="all",
                   help="all: fetch every detail; html: only HTML sites; none: search responses only")
    p.add_argument("--max-pages", type=positive, help="testing limit per source; marks truncated runs partial")
    p.add_argument("--max-details", type=positive, help="testing limit per source; marks truncated runs partial")
    p.add_argument("--delay", type=nonnegative, default=0.5, help="minimum seconds between requests (default: 0.5)")
    p.add_argument("--timeout", type=positive, default=40, help="HTTP timeout in seconds (default: 40)")
    p.add_argument("--retries", type=int, choices=range(0, 11), default=3, help="retries for transient failures (default: 3)")
    args = vars(p.parse_args())
    args["names"] = list(dict.fromkeys(args.pop("sources")))
    try:
        root, state = run(**args)
    except KeyboardInterrupt:
        print("Interrupted. Saved responses and manifests remain on disk.")
        return 130
    except (OSError, RuntimeError) as e:
        p.exit(1, str(e) + "\n")
    print("%s: %s" % (state["status"].upper(), root))
    return {"complete": 0, "failed": 1, "partial": 2}[state["status"]]


if __name__ == "__main__":
    raise SystemExit(main())
