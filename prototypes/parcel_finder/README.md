# Parcel finder prototype (Python, research code)

This prototype finds the cadastral parcel(s) an ad is selling, so the map can draw the real plot outline. It is research code written to measure what works. The production version will be ported to the Java backend.

## Methods, in the order they run

| File | What it does |
|---|---|
| `pf2.py` | Entry point `find_parcels(ad, ocr)`. Routes: (1) a cadastral number in the ad text; (2) a number printed in a photo (`0124301.151`, `0124301151` or `0124301 151`). It must lie near the pin and match the ad's area or explain a multi-parcel or portion sale; a list of similar plots gives no answer. (3) GPS coordinates in the text or on a screenshot; (4) screenshot routes; (5) georeferencing; (6) satellite matching, only when nothing else answered. Finally, when routes disagree it keeps what the text states or two routes agree on. |
| `screenshot_match.py` | Screenshot routes A and B. A reads the sector code plus the parcel label inside the marked outline. B compares the outline's shape with every parcel in the sector or near the pin, using the surrounding lines to break ties. Also holds the cached WFS access to geodata.gov.md. |
| `marking.py` | Finds the parcel a seller marked on a screenshot, in any colour, as an outline or a fill. A second pass for faint markings (pale highlights, thin strips) runs only when no vivid marking is found. |
| `georef.py` | Places a screenshot on the real cadastre by matching its yellow parcel-line pattern (bidirectional chamfer matching, unknown scale, coarse then fine search). It checks the placement by testing whether the printed parcel labels fall inside parcels with those numbers; when the line pattern is ambiguous, it places the screenshot from the labels themselves (`label_vote`). `marked_parcels()` then finds the parcel whose boundary the seller drew over. Then any marking maps to parcels. `settle()` classifies the sale: whole, several (only if the areas add up to the ad's) or portion. |
| `satmatch.py` | Places a top-down satellite screenshot on the national orthophoto (WMS `orthophoto:Ortofoto`). It uses SIFT plus a RANSAC similarity transform: a coarse search ±3.2 km around the pin, then a sharp tile. The marking must overlap its parcel(s) by at least 0.5 (one) or 0.8 (several). |
| `eval2.py` | Evaluation. `precision SNAP S [sets]` hides the text number on known-parcel sets (`gt`, `val`, `val2`, ...). `coverage` runs all methods on a random sample of ads. |
| `ocrbox.swift` | Text recognition with positions, using macOS Vision. Prototype only: the server will use an open-source OCR. |

The scripts expect a scratch folder with downloaded photos and OCR output. The folder paths are hard-coded in `eval2.py` and should be changed before reuse.

## Results (999.md, data from 1 Dec 2026)

Coverage is on one fixed holdout of 200 random ads. Precision is on known ads with the text number hidden.

| Version | Random ads with an exact parcel | Answers right on known ads |
|---|---|---|
| v1: text, photo numbers, green e-Cadastru screenshots | 19–21% | 17 / 17 (tuning) |
| v2: plus markings in any colour, shape check on the label route | 20–22% | 23 / 24 (tuning) |
| v3: plus georeferencing, multi-parcel and portion handling, better text reading | 22.5% | 29 / 30 (tuning) |
| v4: plus GPS and satellite matching, stricter rules | **34%** | 40 / 41 (tuning); **22 / 26** and **24 / 28** on two untouched sets of 80 ads |
| v4 + faint markings (pale fills, thin strips) | **36%** | **21 / 22** on a fifth untouched set (19 / 20 without) |
| v5: georeferencing by parcel labels, map crop, all markings tried, no portion answers | **36%** | **22 / 23** on a sixth untouched set (22 / 24 without) |
| v6: boundary check after placement, fix for parcels without a number | **37%** | **64 / 67** on 185 untouched ads (58 / 61 without) |

Lesson from v4: the satellite route first scored well on the tuning ads, then was wrong 5 of 16 times on fresh ads. Only numbers from untouched known ads count as the accuracy figure. Some misses are seller typos in the ad text (the found parcel has the ad's exact area, the typed number does not), so the true accuracy is somewhat higher than these counts.
