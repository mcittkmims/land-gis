# Land GIS Moldova

The source of truth for this project. It is short on purpose: add something only once it has been decided. If it is not written here, it has not been decided.

## What it is
A web app that brings land-for-sale ads from several Moldovan portals into one map and list. With it, a buyer can compare plots without converting units by hand, see when two ads describe the same plot and why, and see how the asking price has changed. Every record links back to the original ad.

It is not a marketplace, a valuation tool or a legal or cadastral check.

## The one rule
Never show more certainty than the data has:
- keep the source and date of every value;
- show approximate locations as approximate;
- group duplicates automatically, but keep every original ad, with its link and price history, inside the group;
- leave missing values missing.

## Users
- **Buyer** (main user, no account): search, map, compare, shortlist.
- **Admin** (me): runs imports and watches for failures.

## The first version must
1. Collect 999.md, Proimobil and CasaMare every day.
2. Store area in m² (keeping the original value) and prices as published, with no currency conversion.
3. Offer search with filters, and a map that draws each plot's area.
4. Show the price history of each listing.
5. Group duplicate ads automatically and show why they were grouped.

## Map
The map draws plot areas, not points. Zoomed out, plots are smaller than a pixel, so the map shows counts per area until the user zooms in.

**Real plot outlines** come from the state cadastre and are drawn with a solid line:
- Source: geodata.gov.md, WFS layer `cadastru_data:terenuri`, which has 5.2 million parcels with cadastral code, land use and area.
- A parcel is identified through a cadastral number, found in the ad text or read from the ad photos.
- **From the text:** ads use several formats (`9263110.804`, `92631100804`, `5511207.1129`, `0121128 071`). Reading all of them finds a number in **587 of 5,529 999.md ads (11%)**, in 8 CasaMare ads and in no Proimobil ads.
- **From the photos:** many ads include screenshots of e-Cadastru (cadastru.md), the public cadastre portal. They show yellow parcel lines with the plot for sale highlighted in green, often next to the registry panel with the cadastral number.
  - In a random sample of 20 999.md ads, about 15 had such a screenshot.
  - Text recognition (OCR) read a full cadastral number from the photos of 5 of the 20 ads. None of those 5 had the number in their text, and all 8 numbers read exist in the cadastre.
  - When a photo shows several numbers (labels of neighbouring parcels), pick the parcel whose area matches the ad.
- **Measured coverage (200 random 999.md ads, all methods together, 2 Dec 2026): 41 ads (20%) get a confirmed exact parcel, and for 39 of them (20%) the parcel's area also matches the ad.** The 95% range is about 15–26%.
  - The number written in the ad text gives 9%. Photos and screenshots add 12% (23 ads that had no number in the text).
  - Of the other 159 ads: 150 (75%) have only an approximate map pin and 9 (4%) only a village name. None have no location at all.
  - **Progress on one fixed holdout of 200 random 999.md ads:** v1 19%, v2 20%, v3 22.5%, **v4 (3 Dec 2026) 34%** (67 of 200), **36%** (73 of 200) with the faint-marking pass, **v5 36%** (72 of 200; see the georeferencing bullet), **v6 (4 Dec 2026) 37%** (74 of 200). **v9 (10 Dec 2026: learned image matching and a search across the whole commune) 46%** (91 of 200; the rebuilt v6 gives 75). All 75 earlier answers are kept; the 16 new ones all match the ad's area. On the two development sets it was 63 right and 7 wrong (against 48 and 5 before), and on the 185 untouched known ads (20 Dec 2026) it scored **78 of 86 (91%)** against 64 of 67 (96%) for v6.
  - **How often an answer is right** must be measured on known ads that were never used to tune the rules. Tuning sets flatter: v4 scored 40 of 41 on its tuning set but **22 of 26 (85%) on 80 untouched ads**. One of the 4 misses is probably right: the ad's number is missing from the public cadastre (a recent split). After the rules were tightened again, a fourth untouched set scored **24 of 28 (86%)**. Two of its 4 misses are probably seller typos: the found parcel matches the ad's area exactly, while the number in the text is one digit off and has the wrong area. The faint-marking pass was then checked on a fifth untouched set: **21 of 22** with it, 19 of 20 without (2 new answers, both right). v5 on a sixth untouched set: **22 of 23**, against 22 of 24 for the version before it. v6 on 185 untouched known ads (older ads that left 999.md before 1 Dec, and new ads from 3 Dec): **64 of 67 (96%)**; its boundary check added 6 answers, all right. v9 on the same 185 untouched known ads (20 Dec 2026): **78 of 86 (91%)** (`old5` 9/10, `dec3` 5/6, `old3` 34/37, `old4` 30/33); all 8 misses are in the same cadastral sector as the truth (3 already wrong in v6, 5 new via LightGlue).
  - **Georeferencing**: the screenshot is placed on the cadastre by matching its parcel-line pattern, so any marking (outline or fill) maps to parcels. It answers for 12% of random ads.
    - Rows of identical strips match the line pattern in many places. The printed parcel labels then place the screenshot instead: every pair of labels, matched to real parcels with those numbers, implies a scale and a position, and the position most pairs agree on is accepted only if at least 3 labels (and 60% of them) fall in the right parcels.
    - Only the map part of a screenshot is matched (phone and browser bars removed), and the parcels are fetched again around the marking, because the search area can end inside the screenshot.
    - Marking candidates are tried in order; a later one must overlap its answer by at least 0.5 (one parcel) or 0.8 (several). Portion answers are not used: they were wrong all 4 times on known ads.
    - *Boundary check* (v6), used when no marking shape gives an answer: for every real parcel in the placed screenshot, measure how much of its boundary is drawn in a marking colour instead of e-Cadastru yellow. The best parcel needs at least 60%; a runner-up counts only by the edges it does not share with it, and the ad's area breaks a close tie. This reads L-shaped plots, three-sided outlines, thin selection lines and outlines with a measuring line attached, and ignores e-Cadastru's teal building outlines.
    - v5 on six known sets: 6 new right answers, 4 wrong ones removed, 1 new wrong (a neighbouring parcel of the same size). On the 200 random ads one portion answer is gone, one new answer is found, and one satellite answer changed between runs (see Open).
  - Processing is light: about half an hour a night for about 100 new ads, plus a one-time backlog of about 1–2 days on the server. Nothing is trained; the methods are rules, geometry and ready-made text recognition. Prototype code: `prototypes/parcel_finder/`.
  - What the unsolved ads contain (rough visual count): e-Cadastru screenshot where the method declined 14%; a cadastre map marked another way (red or blue outlines, coloured fills, arrows, circles, pins) ~27%; documents, plans or drone photos with an outline ~5%; only field photos ~33%. So about two-thirds of ads contain enough to find the plot; about one-third never will from the ad alone.
- Text recognition sometimes misreads digits: on the other platforms, only 9 of 16 numbers read were real parcels. A number counts only if the cadastre confirms it and its area matches the ad.
- Photos print numbers as `0124301.151`, `0124301151` or `0124301 151`; all three must be read. Reading the last two doubled the correct photo answers on 320 known ads (26 → 56). Some sellers show a list of all their plots: when several listed numbers each match the ad's area, the answer is ambiguous and none is given (this took the errors from 20 to 0).
- A number split over two lines was tested and is not used: joining lines gained 1 ad and added 6 wrong ones, because on e-Cadastru maps a sector code with a parcel label below it looks exactly like a wrapped number.
- When methods disagree on an ad, keep the parcels the ad text states or two methods agree on.
- **From e-Cadastru screenshots without a written number:**
  - The map shows the sector code (7 digits, in small grey text), each parcel's label (its last 3 digits) and a scale bar. The plot for sale is outlined in green.
  - *Label route:* the sector code plus the label inside the green outline gives the cadastral number. It is accepted only if the parcel's real shape matches the outline.
  - *Shape route:* when no label is readable, compare the green outline, measured in metres, with every parcel in the visible sector, or near the pin if no sector code is visible. The surrounding parcel lines break ties. An answer is given only on a clear win: shape overlap of at least 0.9, a good fit with the surrounding lines and a clear gap to the runner-up.
  - Tested on 160 999.md ads whose true parcel is known (80 to tune the rule, then 80 new ads with the rule frozen). The method answered for 17 ads and **was right all 17 times**; for the rest it gave no answer instead of guessing.
  - The detector finds markings in any colour, drawn as an outline or a fill. Pins, arrows, white outlines and small maps inside phone screenshots are not handled yet.
  - *Faint markings* (pale green highlights, thin strips, outlines broken by faint pixels) are tried only on cadastre maps where no vivid marking is found, so they never replace an answer that already works. A faint candidate is rejected if a parcel line runs through it: a marking covers one parcel, a green field crosses several. Red is not grown into faint pixels, because paler red is e-Cadastru's own road and public-land fill.
  - A watermark crossing the outline (as on Proimobil) breaks it; closing the outline with its convex hull fixes this.

**What an ad sells (573 999.md ads with a cadastral number in the text and a stated area):** one whole parcel 71%; several parcels whose areas add up to the ad's area 12%; one parcel listed but the ad's area is larger 7%; several listed, one matching the ad's area 4%; a **portion** of one parcel 3–4% (usually about half of it); number not in the cadastre 2%.
- So the area check must not reject a parcel. It only classifies the sale as whole parcel, several parcels or portion. Misread digits are caught instead by checking that the parcel lies near the ad's pin.
- Map: draw every parcel of a multi-parcel sale. For a portion, draw the parcel and say how much of it is sold (for example "6 of 12 ari"), or draw the seller's own marked portion when the screenshot can be placed on the cadastre.

**Per platform (1 Dec 2026 data; photo results from samples of 8 ads, 20 for 999.md):**

| Platform | Ads | Coordinates | Cadastral no. in text | Cadastre screenshots | Number read from photos |
|---|---|---|---|---|---|
| 999.md | 5,529 | 93%, often far off | 11% | ~15 of 20 | 5 of 20 |
| Romanescu | 166 | 99%, site marks most as approximate (300 m) | 29% | 8 of 8 | 0 of 8 |
| Proimobil | 385 | none | none | ~6 of 8 | 1 of 8 |
| Carpatics | 366 | 100%, site marks them approximate | none | 8 of 8 | 4 of 8 |
| CasaMare | 142 | 99% | 11% | 2 of 6 | 0 of 6 |
| OkeyImobil | 72 | none found | none | ~3 of 8 | 1 of 8 |
| Realist | 73 | 26% | none | 5 of 8 | 1 of 8 |
| Prime Imobil | 30 | not checked | none | ~3 of 8 | not read |

- The last column counts only numbers printed in one piece. Joining the sector code with the label inside the outline finds more, for example on Proimobil and Realist.
- Every sampled Carpatics land photo carries the Proimobil watermark. Carpatics appears to republish Proimobil's listings, with higher-resolution photos that are easier to read.
- Prime Imobil lists mostly orchards and farms, and many of its photos are stamped "VÂNDUT" (sold). The site seems to keep sold properties listed.
- Keep our own copy of the parcels in the database instead of querying the state server live, because it sometimes returns errors.
- The public parcel data is a snapshot, not the live registry: all 2,400 parcels sampled in three areas on 10 Dec 2026 are stamped "data current on 01.01.2026". Plots split or registered after that date are missing from it.

**When no parcel is found,** the ad is shown as an **approximate location with its radius** (for example "within ~300 m"), never as "not confirmed".

**Satellite matching (tested 3 Dec 2026):** the state server also publishes the national **orthophoto** (aerial imagery at 20–50 cm per pixel; WMS layer `orthophoto:Ortofoto`, plus yearly layers for 2016 nationwide, 2020 centre, 2021 south and 2007 at 20 cm). It lines up exactly with the cadastre. We keep our own copy (about 29 GB at 40 cm per pixel) instead of downloading per ad.
- An ad's **top-down satellite screenshot** (including the imagery behind e-Cadastru maps) is placed on the orthophoto by matching distinctive points (roofs, roads, field edges): a coarse search ±3.2 km around the pin catches pins that are kilometres off, then a sharp tile refines it. The seller's marking then lands on cadastral parcels. **In the pipeline it adds about 6% of random ads.**
- A placed marking is trusted only if it really outlines the answer (overlap ≥ 0.5 with one parcel, ≥ 0.8 with several). Wrong answers overlapped 0.07–0.26: the photo was placed correctly but the marking sat across a neighbour. Several parcels are accepted only if they add up to the ad's area, slivers are ignored, and pins/dots and "portion" answers are not used yet (too few right).
- **Oblique drone shots** did not match with this method. They would need stronger (learned) matchers and remain future work.
- **GPS coordinates** in the ad text or printed on a screenshot (Google Maps "point on map") give an exact point. Used only if the point is at least 3 m inside a parcel (not on a shared boundary) and within 1 km of the ad's pin; this adds about 2%.

**Measured on 38 ads whose true parcel is known (1 Dec 2026 data):**
- **Map pins are not reliable.** Only 10 of 37 pins fell inside the true parcel. The median distance was 206 m, and some pins were several kilometres off, even at street zoom.
- **Street plus house number** led to the right parcel only 2 of 9 times; the address usually belongs to another parcel.
- **The area stated in the ad** matched the cadastre in 26 of 38 ads, so area is useful as a check but cannot find the parcel on its own.
- 38 of 40 cadastral numbers were found in the cadastre.

## Duplicates
- Grouping is automatic, with no manual review.
- Two ads are grouped only when several signals agree: nearby location, same area, similar price and similar text.
- Two ads matched to the same cadastral parcel is the strongest signal.
- Location alone is never enough: 1,716 ads on 999.md sit on a spot shared with at least four other ads.
- A group shows why it was formed and keeps each original ad, so a wrong group can be split again.
- Accuracy is measured on a hand-checked sample of pairs.

## Stack
- Backend: Java, Spring Boot
- Database: PostgreSQL + PostGIS
- Frontend: React + TypeScript + MapLibre GL JS

## Not doing
Accounts, alerts, currency conversion, price prediction, ownership checks, posting ads.

## Where things are
- Collector: `../land_data`, written in Python. It works for 8 sources but is not scheduled yet.
- Raw data: `../land_data/data/raw`, covering 17 Sep to 1 Dec 2026 (about 5 GB).

## Open
- Which open-source OCR? Compare Tesseract, PaddleOCR and docTR on the same known ads.
- Satellite "portion" answers and pins/dots: find a reliable rule, then check it on untouched known ads.
- Screenshot markings still missed: e-Cadastru's own green building outlines are taken for markings at close zoom; some sellers draw only three sides of the plot; white outlines (tried: 25 of 26 detections were watermark letters and label boxes); pins and arrows.
- Fresh known ads: the 1 Dec snapshot is used up (560 ads), and so are 334 older ads that left 999.md before 1 Dec (160 of them are now development ads). New 999.md ads bring about 5 known ads a day. Further checks need a few weeks of daily collection.
- Ads whose pin is 2–8 km from the plot: georeferencing searches around the pin and misses. Search a wider area when many parcel labels are readable.
- The national address register (`cadastru_data:adresa_point`, 855,851 points) finds the address an ad gives (29% of 999.md ads fill in a street and house number), but the parcel at that address was right only 14 of 72 times (11 of 19 when its area matched). Use it to place approximate ads more precisely than the pin, not as an exact parcel.
- The satellite route gives slightly different answers between runs (random sampling in feature matching and RANSAC). Fix the random seeds so results repeat.
- When the label is read but the right sector code is not visible, try the neighbouring sectors.
- Which platforms go into the first version? Romanescu has the most cadastral numbers per ad; CasaMare is small and has few screenshots; Carpatics mostly repeats Proimobil.
- Record who at AGCC gave the reuse permission and the access instruction, and in what form (a phone call on 10 Dec 2026; needed for the thesis).
- **Production readiness (required before connecting local PC backend & public launch):**
  - **Private local-backend link (zero open ports / zero public backend URL):** run `cloudflared` (Cloudflare Tunnel) alongside Spring Boot in `docker-compose.yml` and bind `backend:8080` privately to the `land-gis` Worker via **Cloudflare Workers VPC Services** (free on all Workers plans; works on `workers.dev` without a custom domain).
  - **Frontend-only API protection (anti-scraping):** add a Worker entrypoint (`src/worker.ts`, `run_worker_first: ["/api/*"]`) with invisible **Cloudflare Turnstile** issuing a short-lived HMAC-signed `HttpOnly; Secure; SameSite=Strict` session cookie before permitting `/api/*` calls (stops scripts copying `Origin`/`X-Requested-With`), and inject secret `X-Proxy-Token` (Worker Secret) verified in constant time by [ApiSecurityFilter.java](backend/src/main/java/md/landgis/config/ApiSecurityFilter.java) alongside per-IP rate limiting on `CF-Connecting-IP`.
  - **Worker caching (nightly-batch friendly):** enable **Workers Caching** (`cache.enabled: true` in `frontend/wrangler.jsonc`, request collapsing + `Cache-Tag` purge/invalidate) and optionally **Workers KV** (100k reads/day free) for high-hit endpoints (`/api/health`, `/api/rates`, `/api/listings/facets`, default pages, viewed plots) so most reads never hit the home PC and degrade gracefully if the PC sleeps. Always enforce the Turnstile session check *before* reading cached `/api/*` responses, and trigger a cache purge/version bump at the end of each nightly Python pipeline run.
  - Add a rolling cleanup policy for new daily raw snapshots (keep the Sep–Dec archive untouched during development).

## Next
1. Schedule daily collection and run the remaining parcel-finder backlog.
2. When the home PC is ready, wire Cloudflare Tunnel + Workers VPC Service, Worker `/api/*` proxy + Turnstile cookie gate + `X-Proxy-Token`, and Worker caching/KV purge hook, then switch `build:cf` off `VITE_DEMO_MODE=true`.
3. Optional polish: switch MapLibre `Ortho` layer from Esri World Imagery to self-hosted Moldova AGCC orthophoto tiles when ready for production.

## Decisions
- 2026-12-02: fresh start. This file is the reference; the older course documents are background only.
- 2026-12-02: backend in Java (Spring Boot). Frontend in React + MapLibre, chosen for map support.
- 2026-12-02: the map draws plot areas, not points. Real boundaries come from the state cadastre wherever the parcel can be identified.
- 2026-12-02: cadastral numbers are read from both the ad text and the ad photos (OCR), and the parcel is also found from e-Cadastru screenshots (sector code + label, or shape matching). Only confident answers are used. When a parcel is found, its real outline is drawn.
- 2026-12-03: ads without a found parcel are shown as an approximate location with its radius, not as "not confirmed".
- 2026-12-03: each found sale is classified as a whole parcel, several parcels or a portion of a parcel. The ad's area classifies the sale and never rejects a parcel.
- 2026-12-02: duplicates are grouped automatically, with no manual review. The original ads are kept inside each group.
- 2026-12-03: ad screenshots are also matched against the national orthophoto to find the plot.
- 2026-12-03: text recognition on the server must be open source. Apple's OCR is used only in the prototype.
- 2026-12-03: a method's accuracy is reported only from known ads that were never used to tune it.
- 2026-12-03: "portion" answers from georeferencing and satellite matching are not used until a rule proves reliable on untouched ads.
- 2026-12-10: permission obtained to copy and reuse the cadastral parcels and the orthophoto. The system keeps its own copy of both.
- 2026-12-10: the geodata.gov.md parcel service (WFS) now answers only requests that carry a `Referer: https://geodata.gov.md/` header, as the portal's own map sends. AGCC confirmed on a call to access it this way. Our requests include that header.
- 2026-12-10: parcels are read from our own copy, built from one file of the whole public layer (5,206,686 parcels, snapshot 01.01.2026). The file comes from an unofficial mirror (Source Cooperative, `nlebovits/moldova-geodata`) and was checked against the agency's service: 30,423 parcels compared, all present with identical shapes. Cite AGCC as the source and the mirror as the route.
- 2026-12-20: v9 (LightGlue learned matching + commune-wide search) finished untouched accuracy evaluation: **78 of 86 (91%)** on the 185 untouched known ads (+14 right / +5 wrong over v6's 64/67) and **91 of 200 (46%)** on the holdout. All 8 misses fall in the same cadastral sector. Keep v9 as the parcel-finder baseline.
- 2026-12-20: first backend/frontend version has no auth and no admin panel. Frontend (React + MapLibre) supports both Cloudflare Pages (free) and local/self-hosted Docker (Nginx); Spring Boot + PostGIS backend runs in Docker with CORS and cache headers.
- 2026-12-20: single monorepo (`backend/`, `frontend/`, `pipeline/`, `docker-compose.yml`). Nightly batch processing (collect, load, parcel finder v9, deduplication) stays in Python and writes to PostgreSQL + PostGIS; Spring Boot serves the read-only API.
- 2026-12-20: approved the **Polaroid Daylight** frontend design system: 5 routes — Home (`/`), Explore (`/explore`), Listings (`/listings`), Plot Detail (`/plot/:id`), and Saved (`/saved` with built-in `List | Compare` stored client-side under `localStorage` key `landgis.saved.v1`). Features a custom 3-parcel cadastral SVG logo/favicon (`#0F172A`, `#1D63DC`, `#FDBB30`), unified `rounded-lg`/`rounded-xl` daylight styling, color-coded map geometries (`exact_parcel` `#1D63DC`, `portion` `#D97706`, `approximate ~300 m` `#0D9488`, selected `#F59E0B`), `Map | Ortho` basemap toggle, borderless editorial Listings gallery + Swiss ledger Table, and a divider-free asymmetric Plot Detail page with real clickable outbound portal links and interactive Price History (honest text when unchanged).
- 2026-12-21: switched Cloudflare frontend hosting from Pages (superseded) to **Cloudflare Workers Static Assets** (`frontend/wrangler.jsonc`, live at `https://land.chillguys.studio`). Currently builds in zero-backend static demo mode (`VITE_DEMO_MODE=true`, serving exported `frontend/public/demo-data.json`) until the local home-PC backend is linked via Workers VPC Tunnel + Turnstile proxy + Worker caching.
- 2026-12-27 — Show illustrated day and night error screens for blocking failures, panels or notices for partial failures, and recovery actions that preserve the search. The error preview is restricted to localhost during development and excluded from production builds.
- 2026-12-27 — Use the two folded maps as the visual reference for error illustrations. Focus on one recognizable object with a simple shadow and leave out surrounding scenery. Leave the technical explanation and recovery action to the English copy.
