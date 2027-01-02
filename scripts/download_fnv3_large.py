"""Lightweight data-only fetcher for DeepMind FNV3 Large Ensemble (1,000 members).

Downloads the latest cyclogenesis CSV, validates it with pandas, saves
`public/data/fnv3_large_latest.csv`, and writes the XOR/base64 `.dat` file
`public/data/fnv3_large_latest.dat` without requiring Matplotlib or Cartopy.
"""

import base64
from datetime import datetime, timedelta, timezone
import os
import shutil
import subprocess

import pandas as pd
import requests

XOR_KEY = 0xAA


def get_latest_run_url():
    base = (
        "https://deepmind.google.com/science/weatherlab/download/"
        "cyclones/FNV3_LARGE_ENSEMBLE/ensemble/cyclogenesis/csv"
    )
    today = datetime.now(timezone.utc).date()
    dates = [today, today - timedelta(days=1), today - timedelta(days=2), today - timedelta(days=3)]
    hours_desc = ["18", "12", "06", "00"]

    for d in dates:
        date_str = d.strftime("%Y_%m_%d")
        for h in hours_desc:
            url = f"{base}/FNV3_LARGE_ENSEMBLE_{date_str}T{h}_00_cyclogenesis.csv"
            try:
                resp = requests.head(url, allow_redirects=True, timeout=10)
            except requests.RequestException:
                continue
            if resp.status_code == 200:
                print(f"Latest available FNV3 Large run found: {date_str}T{h}:00")
                return date_str, h, url

    raise RuntimeError("No available FNV3_LARGE_ENSEMBLE cyclogenesis runs found in the last 4 days.")


def obfuscate_and_save(input_path, output_path):
    with open(input_path, "rb") as f:
        content_bytes = f.read()
    xored = bytearray([b ^ XOR_KEY for b in content_bytes])
    b64 = base64.b64encode(xored).decode("utf-8")
    with open(output_path, "w", encoding="utf-8") as f:
        f.write(b64)
    print(f"Obfuscated and saved to: {output_path}")


def main():
    os.makedirs("temp_data", exist_ok=True)
    os.makedirs("public/data", exist_ok=True)

    date_str, hour_str, latest_url = get_latest_run_url()
    local_csv = f"temp_data/FNV3_LARGE_ENSEMBLE_{date_str}T{hour_str}_00_cyclogenesis.csv"

    if os.path.exists(local_csv) and os.path.getsize(local_csv) > 1_000_000:
        print(f"Local file {local_csv} found with valid size. Skipping download.")
    else:
        print(f"Downloading latest FNV3 Large run with curl to: {local_csv}")
        subprocess.run(["curl", "-L", "-f", "-o", local_csv, latest_url], check=True)

    # Validate CSV readability & required schema before replacing public/data
    df = pd.read_csv(local_csv, comment="#", nrows=5)
    df.columns = df.columns.str.strip()
    required = {"init_time", "track_id", "sample", "lat", "lon", "minimum_sea_level_pressure_hpa"}
    missing = required - set(df.columns)
    if missing:
        raise RuntimeError(f"Missing required columns in FNV3 Large CSV: {sorted(missing)}")

    out_csv = "public/data/fnv3_large_latest.csv"
    out_dat = "public/data/fnv3_large_latest.dat"
    shutil.copy(local_csv, out_csv)
    obfuscate_and_save(local_csv, out_dat)
    print(f"Saved {out_csv} and {out_dat}")


if __name__ == "__main__":
    main()
