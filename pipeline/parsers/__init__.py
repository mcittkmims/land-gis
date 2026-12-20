"""Portal listing parsers registry."""

from __future__ import annotations

from pathlib import Path
from typing import Callable

from .portal_999 import parse_snapshot as parse_999_snapshot

ParserFn = Callable[[Path], list[dict]]

PARSERS: dict[str, ParserFn] = {
    "999": parse_999_snapshot,
}

__all__ = ["PARSERS", "parse_999_snapshot"]
