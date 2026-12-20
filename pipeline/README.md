# Nightly Python Pipeline

Runs every night (separately from the always-on web app) and writes results to PostgreSQL + PostGIS:

1. **Collect** — download daily ads and photos from portals (currently in `../land_data`).
2. **Load** — normalize area to m² (keeping the original value), preserve published price/currency, and append changes to `listing_change`.
3. **Find the plot** — run parcel finder v9 on new or changed ads against local cadastre + orthophoto copies, writing to `listing_parcel`.
4. **Group duplicates** — automatic two-tier deduplication (same parcel, or multi-signal nearby + area + price + text), writing to `duplicate_group` and `duplicate_group_member`.

## Running on Linux (NVIDIA / CUDA)

To run the pipeline on a Linux host (for example, Bazzite with Ryzen 7 4800H + GTX 1660 Ti 6 GB VRAM):

1. **Enable CUDA in `pipeline/parcel_finder/lgmatch.py`:**
   - Line 40: update device selection from MPS-only to:
     `dev = torch.device("cuda" if torch.cuda.is_available() else ("mps" if torch.backends.mps.is_available() else "cpu"))`
   - Lines 339–340 (`_free()`): also call `torch.cuda.empty_cache()` when `dev.type == "cuda"`.
   - *Optional speedup:* on Turing+ GPUs (such as the GTX 1660 Ti), consider wrapping inference in `torch.amp.autocast("cuda", dtype=torch.float16)` and/or re-enabling LightGlue's early-exit defaults (`depth_confidence` / `width_confidence`), then re-check holdout accuracy after tuning.
2. **Replace macOS `ocrbox` with open-source OCR in `pipeline/find_parcels.py`:**
   - `ocrbox` relies on macOS Vision and is skipped on Linux (`run_ocr()` returns `{}`), which disables photo-number OCR and e-Cadastru label reading (routes `photo`, `A`, and label-vote `G`).
   - Swap in PaddleOCR, docTR, or Tesseract before running full Linux jobs.
3. **Environment & Bazzite setup:**
   - Use a `bazzite-nvidia` image (for NVIDIA drivers) and run the pipeline inside a Python venv or `distrobox` with a CUDA-enabled PyTorch wheel (installed from the PyTorch CUDA index) plus `pipeline/requirements.txt` (and `kornia`, `opencv-python-headless`, `numpy`).
   - Run PostgreSQL + PostGIS and the Spring Boot backend via Docker/Podman (`docker compose up -d`).
4. **Copy static map data & set environment variables:**
   - Copy the ~20 GB orthophoto tile cache (`research/parcel_finder/cache/`) and the 1.7 GB `parcels.sqlite` once.
   - Configure `PF_CACHE`, `PF_PARCELS_DB`, `RAW_DATA_DIR`, and `DATABASE_URL` in `.env` (keeping `PF_ORTHO_LOCAL=1`).
   - Run the full pipeline with `python -m pipeline.run_nightly`.
