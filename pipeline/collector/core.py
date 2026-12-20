"""HTTP archiving, pagination, and per-source failure isolation."""

import fcntl
import hashlib
import http.client
import json
import os
import socket
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request as URLRequest, urlopen
from urllib.parse import urlencode

from .sources import SOURCES


def now():
    return datetime.now(timezone.utc).isoformat()


def atomic_write(path, body):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + ".tmp")
    with temp.open("wb") as f:
        f.write(body)
    os.replace(temp, path)


def write_json(path, value):
    atomic_write(path, (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))


@contextmanager
def run_lock(output):
    output.mkdir(parents=True, exist_ok=True)
    with (output / ".collector.lock").open("a+") as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError("Another collector is already using " + str(output))
        try:
            f.seek(0)
            f.truncate()
            f.write(str(os.getpid()))
            f.flush()
            yield
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


class HTTP:
    def __init__(self, root, delay=0.5, timeout=40, retries=3, opener=urlopen, sleep=time.sleep):
        self.root = root
        self.delay, self.timeout, self.retries = delay, timeout, retries
        self.opener, self.sleep = opener, sleep
        self.last_request = None

    def fetch(self, request, relative):
        headers = {"User-Agent": "Mozilla/5.0 (compatible; LandSnapshot/1.0)",
                   "Accept-Encoding": "identity", **(request.headers or {})}
        payload = None
        if request.payload is not None:
            if request.form:
                payload = urlencode(request.payload).encode()
                headers["Content-Type"] = "application/x-www-form-urlencoded"
            else:
                payload = json.dumps(request.payload, ensure_ascii=False).encode()
                headers["Content-Type"] = "application/json"
        method = "POST" if payload is not None else "GET"
        for attempt in range(1, self.retries + 2):
            if self.last_request is not None:
                self.sleep(max(0, self.delay - (time.monotonic() - self.last_request)))
            self.last_request = time.monotonic()
            meta = {"requested_at": now(), "method": method, "url": request.url,
                    "request_headers": headers, "payload": request.payload, "attempt": attempt}
            retryable = False
            response_headers = {}
            body = None
            try:
                req = URLRequest(request.url, data=payload, headers=headers)
                with self.opener(req, timeout=self.timeout) as response:
                    body = response.read()
                    response_headers = {k.lower(): v for k, v in response.headers.items()}
                    meta.update(status=response.status, final_url=response.url, headers=response_headers)
                success = True
            except HTTPError as e:
                body = e.read()
                response_headers = {k.lower(): v for k, v in e.headers.items()}
                meta.update(status=e.code, final_url=e.url, headers=response_headers, error=str(e))
                retryable = e.code in (408, 425, 429, 500, 502, 503, 504)
                success = False
            except (URLError, TimeoutError, socket.timeout, ConnectionError, OSError, http.client.HTTPException) as e:
                meta.update(error=str(e))
                retryable, success = True, False
            path = Path(relative)
            if not success:
                path = path.with_name(path.stem + ".attempt-" + str(attempt) + ".error" + path.suffix)
            if body is not None:
                atomic_write(self.root / path, body)
                meta.update(body_file=str(path), bytes=len(body), sha256=hashlib.sha256(body).hexdigest())
            write_json(self.root / (str(path) + ".meta.json"), meta)
            if success:
                return body, response_headers
            if not retryable or attempt > self.retries:
                raise RuntimeError("Request failed: " + request.url + ": " + meta["error"])
            wait = min(60, 2 ** attempt)
            retry_after = response_headers.get("retry-after")
            if retry_after:
                try:
                    wait = max(wait, float(retry_after))
                except ValueError:
                    try:
                        wait = max(wait, (parsedate_to_datetime(retry_after) - datetime.now(timezone.utc)).total_seconds())
                    except (ValueError, TypeError):
                        pass
            # Long backoffs must not leave an operator wondering whether the job is stuck.
            print("Retrying in %.0fs: %s" % (wait, request.url), flush=True)
            while wait > 0:
                self.sleep(min(wait, 60))
                wait -= 60


def collect_source(source, directory, http, *, max_pages=None, max_details=None, details="all"):
    directory.mkdir(parents=True, exist_ok=True)
    state = {"source": source.name, "scope": source.scope, "started_at": now(),
             "status": "running", "pages": 0, "listings": 0, "details_saved": 0,
             "pagination_complete": False, "totals_observed": [], "errors": [], "limits": [],
             "details_mode": details, "duplicate_occurrences": 0}
    records, found = {}, {}

    def checkpoint():
        state["listings"] = len(records)
        write_json(directory / "index.json", list(records.values()))
        write_json(directory / "manifest.json", state)

    checkpoint()
    cursor, visited = source.initial, set()
    try:
        while cursor is not None:
            if cursor in visited:
                raise ValueError("Pagination repeated cursor " + str(cursor))
            visited.add(cursor)
            request = source.request(cursor)
            filename = "pages/%05d.%s" % (state["pages"] + 1, request.kind)
            body, headers = http.fetch(request, filename)
            page = source.parse(body, headers, cursor)
            state["pages"] += 1
            if page.total is not None:
                state["totals_observed"].append(page.total)
            previous_count = len(records)
            for listing in page.listings:
                if listing.id in records:
                    state["duplicate_occurrences"] += 1
                    records[listing.id]["page_files"].append(filename)
                else:
                    found[listing.id] = listing
                    records[listing.id] = {"id": listing.id, "url": listing.url, "page_files": [filename]}
            print("%s: page %s, %s unique listings" % (source.name, state["pages"], len(records)), flush=True)
            checkpoint()
            if page.listings and len(records) == previous_count:
                raise ValueError("Page repeated only previously seen listings")
            cursor = page.next_cursor
            if cursor is None:
                state["pagination_complete"] = True
                break
            if max_pages and state["pages"] >= max_pages:
                state["limits"].append("max_pages")
                break
        totals = state["totals_observed"]
        if state["pagination_complete"] and totals and len(records) != totals[-1]:
            state["errors"].append("Unique listing count %s differs from advertised total %s" % (len(records), totals[-1]))
        if totals and len(set(totals)) > 1:
            state["errors"].append("Inventory total changed during pagination; rerun for a consistent snapshot")
    except Exception as e:
        state["errors"].append("Search: " + str(e))
    except BaseException:
        state["status"] = "interrupted"
        checkpoint()
        raise
    checkpoint()
    detail_attempts = 0
    for ident, listing in found.items():
        if details == "none" or (details == "html" and listing.detail.kind != "html"):
            continue
        if max_details is not None and detail_attempts >= max_details:
            state["limits"].append("max_details")
            break
        detail_attempts += 1
        # IDs from source responses are untrusted; use a filesystem-safe stable key.
        safe_id = hashlib.sha256(ident.encode()).hexdigest()[:24]
        filename = "details/" + safe_id + "." + listing.detail.kind
        try:
            body, _ = http.fetch(listing.detail, filename)
            records[ident]["detail_file"] = filename
            source.validate_detail(body, listing)
            records[ident]["detail_validated"] = True
            state["details_saved"] += 1
        except Exception as e:
            records[ident]["detail_error"] = str(e)
            state["errors"].append("Detail " + ident + ": " + str(e))
        except BaseException:
            state["status"] = "interrupted"
            checkpoint()
            raise
        if detail_attempts % 25 == 0:
            checkpoint()
            print("%s: %s/%s detail pages fetched" % (source.name, detail_attempts, len(found)), flush=True)
    state["status"] = "failed" if state["errors"] else "partial" if state["limits"] else "complete"
    state["finished_at"] = now()
    checkpoint()
    print("%s: %s (%s listings, %s details)" % (source.name, state["status"], len(records), state["details_saved"]), flush=True)
    return state


def run(output, names, *, delay=0.5, timeout=40, retries=3, max_pages=None, max_details=None,
        details="all", http_factory=HTTP):
    output = Path(output).resolve()
    with run_lock(output):
        local = datetime.now().astimezone()
        root = output / local.strftime("%Y-%m-%d") / (local.strftime("%H%M%S-%f") + "-" + uuid.uuid4().hex[:6])
        root.mkdir(parents=True)
        state = {"started_at": now(), "status": "running", "requested_sources": names,
                 "options": {"details": details, "max_pages": max_pages, "max_details": max_details,
                             "delay": delay, "timeout": timeout, "retries": retries}, "sources": {}}
        write_json(root / "manifest.json", state)
        print("Snapshot: " + str(root), flush=True)
        try:
            for name in names:
                directory = root / name
                try:
                    http = http_factory(directory, delay=delay, timeout=timeout, retries=retries)
                    state["sources"][name] = collect_source(SOURCES[name], directory, http,
                        max_pages=max_pages, max_details=max_details, details=details)
                except Exception as e:
                    state["sources"][name] = {"status": "failed", "errors": [str(e)]}
                    print(name + ": failed: " + str(e), flush=True)
                write_json(root / "manifest.json", state)
            statuses = [s["status"] for s in state["sources"].values()]
            state["status"] = "failed" if "failed" in statuses else "partial" if "partial" in statuses else "complete"
        except BaseException:
            state["status"] = "interrupted"
            raise
        finally:
            state["finished_at"] = now()
            write_json(root / "manifest.json", state)
        return root, state
