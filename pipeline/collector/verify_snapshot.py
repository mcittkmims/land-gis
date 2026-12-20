"""Validate a saved snapshot without issuing additional network requests."""

import argparse
import copy
import hashlib
import json
import sys
from pathlib import Path

from .sources import SOURCES


class VerificationError(ValueError):
    """An archive failed a specific integrity or completeness check."""


def check(condition, message):
    if not condition:
        raise VerificationError(message)


def verify(root, require_all=False, require_complete=False):
    root = Path(root)
    if not (root / "manifest.json").exists():
        candidates = list(root.glob("*/*/manifest.json"))
        if not candidates:
            raise ValueError(
                "No saved snapshots found under " + str(root.resolve()) + ".\n"
                "Verification only checks saved files; it does not download listings.\n"
                "Run collection first: python3 collect_land.py\n"
                "If you used --output, pass that archive directory to this verifier."
            )
        root = sorted(candidates)[-1].parent
    manifest = json.loads((root / "manifest.json").read_text())
    check(manifest["status"] in ("complete", "partial"),
          "%s: run status is %s; inspect manifest.json for errors" % (root, manifest["status"]))
    if require_all or require_complete:
        check(set(manifest["sources"]) == set(SOURCES), "%s: expected all eight sources" % root)
    if require_complete:
        check(manifest["status"] == "complete", "%s: run is not complete" % root)
    total_listings = 0
    for name, summary in manifest["sources"].items():
        directory = root / name
        state = json.loads((directory / "manifest.json").read_text())
        check(state == summary, "Source and run manifest differ: " + name)
        check(not state["errors"], "%s: recorded errors: %s" % (name, state["errors"]))
        check(state["status"] in ("complete", "partial"), "%s: source status is %s" % (name, state["status"]))
        if require_complete:
            check(state["status"] == "complete" and state["pagination_complete"],
                  "%s: collection or pagination is incomplete" % name)
        check(state["status"] != "partial" or state["limits"], "%s: unexplained partial result" % name)
        if require_all:
            check(state["pages"] >= 2, "%s: live verification requires two pages per source" % name)
            check(state["details_saved"] >= 1, "No validated detail for " + name)
        index = json.loads((directory / "index.json").read_text())
        check(len(index) == state["listings"], "%s: index count differs from manifest listing count" % name)
        source, cursor, discovered = SOURCES[name], SOURCES[name].initial, {}
        archived_filters = None
        last_total = None
        for i in range(1, state["pages"] + 1):
            check(cursor is not None, "%s: page %s occurs after the end of pagination" % (name, i))
            request = source.request(cursor)
            path = directory / ("pages/%05d.%s" % (i, request.kind))
            meta = json.loads(Path(str(path) + ".meta.json").read_text())
            if name == "999":
                # Older snapshots include all offer types. Use the saved first-page
                # filter, then require it to stay identical throughout pagination.
                if i == 1:
                    try:
                        archived_filters = copy.deepcopy(meta["payload"]["variables"]["input"]["filters"])
                    except (KeyError, TypeError) as error:
                        raise VerificationError("%s: missing archived GraphQL filters" % path) from error
                    check(isinstance(archived_filters, list), "%s: invalid archived GraphQL filters" % path)
                request.payload["variables"]["input"]["filters"] = archived_filters
            check(meta["url"] == request.url, "%s: request URL differs from the expected pagination URL" % path)
            check(meta["payload"] == request.payload,
                  "%s: request payload differs from the archived filter or expected pagination" % path)
            page = source.parse(path.read_bytes(), meta["headers"], cursor)
            discovered.update((x.id, x) for x in page.listings)
            cursor = page.next_cursor
            last_total = page.total
        check(len({x["id"] for x in index}) == len(index), "%s: duplicate IDs in index" % name)
        check(set(discovered) == {x["id"] for x in index}, "%s: index does not match raw pages" % name)
        check(state["pagination_complete"] == (cursor is None), "%s: pagination boundary differs from manifest" % name)
        if state["pagination_complete"] and last_total is not None:
            check(len(discovered) == last_total, "%s: unique listing count differs from the API total" % name)
        for metadata in directory.rglob("*.meta.json"):
            meta = json.loads(metadata.read_text())
            if "body_file" in meta:
                body = (directory / meta["body_file"]).read_bytes()
                check(len(body) == meta["bytes"], "%s: raw response byte count differs from metadata" % metadata)
                check(hashlib.sha256(body).hexdigest() == meta["sha256"], "%s: raw response checksum mismatch" % metadata)
        for row in index:
            check(row["url"] == discovered[row["id"]].url, "%s: listing %s URL differs from raw page" % (name, row["id"]))
            for page in row["page_files"]:
                check((directory / page).is_file(), "%s: missing referenced page %s" % (name, page))
            if row.get("detail_validated"):
                try:
                    source.validate_detail((directory / row["detail_file"]).read_bytes(), discovered[row["id"]])
                except (ValueError, KeyError, TypeError) as error:
                    raise VerificationError("%s: invalid detail: %s" % (directory / row["detail_file"], error)) from error
        check(sum(bool(x.get("detail_validated")) for x in index) == state["details_saved"],
              "%s: validated detail count differs from manifest" % name)
        total_listings += len(index)
        print("%s: %s listings, %s pages, %s validated details" %
              (name, len(index), state["pages"], state["details_saved"]))
    print("SNAPSHOT VERIFIED: %s sources, %s indexed listings at %s" %
          (len(manifest["sources"]), total_listings, root))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path)
    parser.add_argument("--require-all", action="store_true")
    parser.add_argument("--require-complete", action="store_true")
    args = parser.parse_args(argv)
    try:
        verify(args.path, args.require_all, args.require_complete)
    except (OSError, ValueError, AssertionError, KeyError, TypeError) as error:
        print("Verification failed: " + (str(error) or type(error).__name__), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
