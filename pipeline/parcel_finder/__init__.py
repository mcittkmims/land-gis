"""Runtime package wrapping Parcel Finder v9 modules.

Sets default environment variables from pipeline.config before any submodule
(such as screenshot_match or parcels_local) reads them at import time.
"""

import os
import sys

from pipeline import config

os.environ.setdefault("PF_ORTHO_LOCAL", "1")
os.environ.setdefault("PF_CACHE", str(config.ORTHO_CACHE_DIR))
os.environ.setdefault("PF_PARCELS_DB", str(config.PARCELS_SQLITE))

_HERE = os.path.dirname(os.path.abspath(__file__))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)
