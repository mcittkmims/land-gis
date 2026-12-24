"""Portal listing parsers registry."""

from __future__ import annotations

from pathlib import Path
from typing import Callable

from .portal_999 import parse_snapshot as parse_999_snapshot
from .portal_accesimobil import parse_snapshot as parse_accesimobil_snapshot
from .portal_carpatics import parse_snapshot as parse_carpatics_snapshot
from .portal_casamare import parse_snapshot as parse_casamare_snapshot
from .portal_okeyimobil import parse_snapshot as parse_okeyimobil_snapshot
from .portal_proimobil import parse_snapshot as parse_proimobil_snapshot
from .portal_realist import parse_snapshot as parse_realist_snapshot

ParserFn = Callable[[Path], list[dict]]

PARSERS: dict[str, ParserFn] = {
    "999": parse_999_snapshot,
    "proimobil": parse_proimobil_snapshot,
    "casamare": parse_casamare_snapshot,
    "carpatics": parse_carpatics_snapshot,
    "accesimobil": parse_accesimobil_snapshot,
    "realist": parse_realist_snapshot,
    "okeyimobil": parse_okeyimobil_snapshot,
}

__all__ = [
    "PARSERS",
    "parse_999_snapshot",
    "parse_proimobil_snapshot",
    "parse_casamare_snapshot",
    "parse_carpatics_snapshot",
    "parse_accesimobil_snapshot",
    "parse_realist_snapshot",
    "parse_okeyimobil_snapshot",
]
