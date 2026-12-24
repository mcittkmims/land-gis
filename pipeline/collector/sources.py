"""Site-specific read-only searches. Keep raw bodies untouched in the archive."""

import html as htmllib
import json
import re
from dataclasses import dataclass
from html.parser import HTMLParser
from urllib.parse import urlencode, urljoin, urlparse, parse_qs, quote


SEARCH_QUERY = """query SearchAds($input: Ads_SearchInput!) {
  searchAds(input: $input) { count ads { id title
    price: feature(id: 2) { value } images: feature(id: 14) { value }
    region: feature(id: 7) { value } contacts: feature(id: 16) { value }
    body: feature(id: 13) { value } offer_type: feature(id: 1) { value }
    author_type: feature(id: 795) { value }
  } }
}"""
DETAIL_QUERY = """query { advert(input: {id: %s}) {
  id title posted subCategory { id url }
  groups(placement: VIEW_ONE_DESKTOP) {
    title controls { title option_title feature { id type value } }
  }
} }"""
HEADERS_999 = {"Origin": "https://999.md", "Referer": "https://999.md/ro/search",
               "lang": "ro", "source": "desktop_redesign"}


@dataclass
class Request:
    url: str
    payload: object = None
    form: bool = False
    headers: object = None
    kind: str = "json"


@dataclass
class Listing:
    id: str
    url: str
    detail: Request


@dataclass
class Page:
    listings: list
    next_cursor: object
    total: object = None


def url(base, **params):
    return base + "?" + urlencode(params)


def segment(value):
    return quote(str(value), safe="")


def unique(items):
    return list({x.id: x for x in items}.values())


class HTML(HTMLParser):
    def __init__(self, text):
        super().__init__(convert_charrefs=True)
        self.links = []
        self.scripts = []
        self.current_script = None
        self.feed(text)

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag in ("a", "link") and a.get("href"):
            self.links.append(a)
        if tag == "script" and a.get("type") == "application/ld+json":
            self.current_script = ""

    def handle_data(self, data):
        if self.current_script is not None:
            self.current_script += data

    def handle_endtag(self, tag):
        if tag == "script" and self.current_script is not None:
            self.scripts.append(self.current_script)
            self.current_script = None


def json_objects(value):
    if isinstance(value, dict):
        yield value
        for v in value.values():
            yield from json_objects(v)
    elif isinstance(value, list):
        for v in value:
            yield from json_objects(v)


def html_listing(href, base, pattern):
    full = urljoin(base, href).split("#", 1)[0].split("?", 1)[0]
    if urlparse(full).hostname != urlparse(base).hostname:
        raise ValueError("Unexpected external listing URL: " + full)
    match = re.search(pattern, urlparse(full).path)
    if not match:
        raise ValueError("Unrecognized listing URL: " + full)
    return Listing(match.group(1), full, Request(full, kind="html"))


class Source:
    def __init__(self, name, scope, initial=1):
        self.name, self.scope, self.initial = name, scope, initial

    def request(self, cursor):
        if self.name == "999":
            return Request("https://999.md/graphql", {"query": SEARCH_QUERY, "variables": {
                "input": {"subCategoryId": 1407, "pagination": {"limit": 78, "skip": cursor},
                          "sort": "SORT_ADS_DATE_DESC", "source": "AD_SOURCE_DESKTOP_REDESIGN",
                          "filters": [{"filterId": 16, "features": [
                              {"featureId": 1, "optionIds": [776]}
                          ]}]}}}, headers=HEADERS_999)
        if self.name == "casamare":
            return Request(url("https://casamare.md/casamare/public/objects",
                               kind="land", page=cursor, pageSize=50))
        if self.name == "carpatics":
            return Request(url("https://carpatics.md/api/ads", categoryId="imobiliare",
                               subcategoryId="land", country="MD", limit=50, page=cursor))
        if self.name == "proimobil":
            return Request(url("https://api.proimobil.md/v1/properties",
                               filter="status:active;category:land", limit=250, offset=cursor,
                               embedded="agents,city,region"))
        if self.name == "okeyimobil":
            # next_page_url drops the category; always rebuild the filtered request.
            return Request(url("https://api.okeyimobil.md/api/property",
                               property_type="land_plots", locale="ro", page=cursor))
        if self.name == "romanescu":
            return Request(url("https://romanescu.md/imobiliare-terenuri", page=cursor), kind="html")
        if self.name == "realist":
            return Request(url("https://www.realist.md/terenuri/", page=cursor), kind="html")
        if self.name == "primeimobil":
            return Request("https://primeimobil.md/frontend/ajax/ro/1/" + str(cursor),
                           {"order": "id DESC", "view": "grid", "page_num": cursor,
                            "v_search_option_2": "Teren"}, form=True)
        if self.name == "accesimobil":
            return Request(url("https://accesimobil.md/terenuri-vanzare", page=cursor), kind="html")
        raise ValueError(self.name)

    def parse(self, body, headers, cursor):
        text = body.decode("utf-8-sig")
        name = self.name
        if name in ("realist", "romanescu", "accesimobil"):
            return self.parse_html(text, cursor)
        d = json.loads(text)
        if name == "999":
            if d.get("errors"):
                raise ValueError("GraphQL errors: " + str(d["errors"]))
            data = d["data"]["searchAds"]
            rows, total = data["ads"], int(data["count"])
            listings = [Listing(str(r["id"]), "https://999.md/ro/" + str(r["id"]),
                                Request("https://999.md/graphql",
                                        {"query": DETAIL_QUERY % json.dumps(str(r["id"]))},
                                        headers=HEADERS_999)) for r in rows]
            nxt = cursor + len(rows) if cursor + len(rows) < total else None
        elif name == "casamare":
            rows, total = d["items"], int(d["total"])
            if int(d["page"]) != cursor:
                raise ValueError("CasaMare ignored requested page")
            if any(r["kind"] != "land" for r in rows):
                raise ValueError("CasaMare returned non-land listings")
            listings = [Listing(str(r["id"]), "https://casamare.md/" + r["slug"] + "/",
                                Request("https://casamare.md/casamare/public/objects/" + segment(r["slug"])))
                        for r in rows]
            nxt = cursor + 1 if cursor * int(d["pageSize"]) < total else None
        elif name == "carpatics":
            rows, pg = d["data"], d["pagination"]
            total = int(pg["total"])
            if int(pg["page"]) != cursor:
                raise ValueError("Carpatics ignored requested page")
            if any(r["subcategoryId"] != "land" or r["country"] != "MD" for r in rows):
                raise ValueError("Carpatics returned listings outside the requested scope")
            listings = [Listing(str(r["id"]), "https://carpatics.md/ads/" + r["slug"],
                                Request("https://carpatics.md/api/ads/" + segment(r["slug"]))) for r in rows]
            nxt = cursor + 1 if cursor < int(pg["totalPages"]) else None
        elif name == "proimobil":
            if not isinstance(d, list):
                raise ValueError("Expected a Proimobil array")
            rows = d
            total = int(headers["x-total-count"])
            if any(r["category"] != "land" or r["status"] != "active" for r in rows):
                raise ValueError("Proimobil returned listings outside the requested scope")
            listings = []
            for r in rows:
                slug = r["i18n"]["ro"]["url"]
                listings.append(Listing(str(r["id"]), "https://proimobil.md/terenuri-in-chisinau/" + slug,
                                        Request(url("https://api.proimobil.md/v1/url/properties/" + segment(slug),
                                                    embedded="agents,city,region"))))
            # The API caps results at 250. Advance by the actual response length.
            nxt = cursor + len(rows) if cursor + len(rows) < total else None
        elif name == "okeyimobil":
            rows, total = d["data"], int(d["total"])
            if int(d["current_page"]) != cursor:
                raise ValueError("OkeyImobil ignored requested page")
            if any(r["property_type"] != "land_plots" for r in rows):
                raise ValueError("OkeyImobil returned non-land listings")
            listings = [Listing(str(r["id"]), "https://okeyimobil.md/properties/" + str(r["id"]),
                                Request(url("https://api.okeyimobil.md/api/property/" + segment(r["id"]),
                                            locale="ro"))) for r in rows]
            nxt = cursor + 1 if cursor < int(d["last_page"]) else None
        elif name == "primeimobil":
            total = int(d["total_rows"])
            h = HTML(d["print"])
            listings = unique([html_listing(a["href"], "https://primeimobil.md", r"/property/(\d+)/")
                               for a in h.links if re.search(r"/property/\d+/", a["href"])])
            # Count cards, never the marker array (which repeats the entire inventory).
            nxt = cursor + len(listings) if cursor + len(listings) < total else None
        else:
            raise ValueError(name)
        if total < 0 or (not listings and (total > 0 or nxt is not None)):
            raise ValueError("Empty page before the advertised end of results")
        return Page(listings, nxt, total)

    def parse_html(self, text, cursor):
        if self.name == "accesimobil":
            m = re.search(r'data-page="([^"]+)"', text)
            if not m:
                raise ValueError("AccesImobil Inertia data-page missing")
            dp = json.loads(htmllib.unescape(m.group(1)))
            re_obj = dp.get("props", {}).get("real_estates") or {}
            rows = re_obj.get("data") or []
            meta = re_obj.get("meta") or {}
            total = int(meta.get("total", len(rows)))
            last_page = int(meta.get("last_page", cursor))
            listings = []
            for r in rows:
                cid = str(r.get("crm_id") or r.get("id") or "").strip()
                rel = str(r.get("url") or "").lstrip("/")
                if not cid or not rel:
                    continue
                full = "https://accesimobil.md/" + rel
                listings.append(Listing(cid, full, Request(full, kind="html")))
            if not listings and total > 0:
                raise ValueError("AccesImobil returned empty page before end")
            nxt = cursor + 1 if cursor < last_page else None
            return Page(listings, nxt, total)

        h = HTML(text)
        if self.name == "romanescu":
            listings = unique([html_listing(a["href"], "https://romanescu.md", r"-(\d+)$")
                               for a in h.links if "stretched-link" in a.get("class", "").split()])
            next_links = [a for a in h.links if "next" in a.get("rel", "").split()]
            nxt = None
            if next_links:
                nxt = int(parse_qs(urlparse(next_links[0]["href"]).query)["page"][0])
        else:
            items = None
            for script in h.scripts:
                try:
                    objects = list(json_objects(json.loads(script)))
                except ValueError:
                    continue
                for obj in objects:
                    if obj.get("@type") == "ItemList":
                        items = obj["itemListElement"]
            if items is None:
                raise ValueError("Realist ItemList missing; response is not a verified empty result")
            listings = [html_listing(i["url"], "https://www.realist.md", r"-cp(\d+)/?$") for i in items]
            pages = [int(parse_qs(urlparse(a["href"]).query)["page"][0]) for a in h.links
                     if "page" in parse_qs(urlparse(a["href"]).query)]
            nxt = cursor + 1 if any(p > cursor for p in pages) else None
        if not listings:
            raise ValueError("No land cards found; cannot distinguish an empty market from changed HTML")
        if nxt is not None and nxt <= cursor:
            raise ValueError("Pagination did not advance")
        return Page(listings, nxt)

    def validate_detail(self, body, listing):
        if listing.detail.kind == "json":
            d = json.loads(body)
            if not d or (isinstance(d, dict) and d.get("errors")):
                raise ValueError("Missing detail or API error")
            if self.name == "999":
                d = d["data"]["advert"]
            elif self.name == "okeyimobil" and isinstance(d, dict) and "data" in d:
                d = d["data"]
            if not isinstance(d, dict) or str(d.get("id")) != listing.id:
                raise ValueError("Detail response does not match requested listing " + listing.id)
        else:
            raw = body.decode("utf-8-sig")
            if self.name == "accesimobil":
                if 'data-page="' not in raw or "realEstate" not in raw:
                    raise ValueError("AccesImobil detail Inertia payload missing for " + listing.id)
                return
            h = HTML(raw)
            canonical = [a["href"] for a in h.links if a.get("rel") == "canonical"]
            if not canonical or urlparse(canonical[0]).path.rstrip("/") != urlparse(listing.url).path.rstrip("/"):
                raise ValueError("Detail canonical missing or different; possible removed listing/challenge")


SOURCES = {s.name: s for s in [
    Source("999", "Land subcategory 1407; for sale only (offer type 776, Vând)", 0),
    Source("casamare", "kind=land; sale and rent"),
    Source("carpatics", "subcategoryId=land, country=MD; all offer types"),
    Source("proimobil", "status=active, category=land; all transaction types", 0),
    Source("romanescu", "/imobiliare-terenuri; all land"),
    Source("okeyimobil", "property_type=land_plots; sale and rent"),
    Source("realist", "/terenuri/; all land (sale and rent)"),
    Source("primeimobil", "v_search_option_2=Teren; sale and rent", 0),
    Source("accesimobil", "/terenuri-vanzare; land for sale"),
]}
