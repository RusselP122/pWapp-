"""Download and obfuscate latest WeatherNext / DeepMind ensemble cyclone tracks (data-only).

Fetches the latest cyclogenesis and paired ensemble-mean CSVs for:
  - FNV3P2 (GDM WNCP2)
  - FNV3P1 (GDM WNCP1)
  - WNV3   (GDM WNCv3, also copied to oper_* for backward compatibility)

Outputs CSV + XOR/base64 `.dat` files into `public/data/`.
Static PNG plotting is no longer needed because Forecast.jsx renders tracks live on Canvas.
"""

import base64
from datetime import datetime, timedelta, timezone
import os
import shutil
import subprocess

import pandas as pd
import requests

XOR_KEY = 0xAA


def get_latest_run_datetime(target_model=None):
    models = [target_model] if target_model else ["FNV3P2", "FNV3P1", "WNV3"]
    today = datetime.now(timezone.utc).date()
    dates = [today, today - timedelta(days=1), today - timedelta(days=2), today - timedelta(days=3)]
    hours_desc = ["18", "12", "06", "00"]

    for d in dates:
        date_str = d.strftime("%Y_%m_%d")
        for h in hours_desc:
            for model in models:
                url = (
                    f"https://deepmind.google.com/science/weatherlab/download/cyclones/"
                    f"{model}/ensemble/cyclogenesis/csv/{model}_{date_str}T{h}_00_cyclogenesis.csv"
                )
                try:
                    resp = requests.head(url, allow_redirects=True, timeout=6)
                    if resp.status_code == 200:
                        print(f"Latest available run found: {model} {date_str}T{h}:00")
                        return date_str, h
                except requests.RequestException:
                    continue

    raise RuntimeError(f"No available cyclogenesis runs found for {models} in the last 4 days.")


def obfuscate_and_save(input_path, output_path):
    try:
        with open(input_path, "rb") as f:
            content_bytes = f.read()
        xored = bytearray([b ^ XOR_KEY for b in content_bytes])
        b64 = base64.b64encode(xored).decode("utf-8")
        with open(output_path, "w", encoding="utf-8") as f:
            f.write(b64)
        print(f"Obfuscated and saved to: {output_path}")
    except Exception as e:
        print(f"Error obfuscating {input_path}: {e}")


def fetch_and_save_model(model, latest_url, date_str, hour_str):
    os.makedirs("temp_data", exist_ok=True)
    local_csv = f"temp_data/{model}_{date_str}T{hour_str}_00_cyclogenesis.csv"
    print(f"Downloading latest run for {model} with curl to: {local_csv}")
    try:
        subprocess.run(["curl", "-L", "-f", "-o", local_csv, latest_url], check=True)
    except subprocess.CalledProcessError as e:
        print(f"Error: curl failed to download CSV for {model}: {e}")
        return

    try:
        data = pd.read_csv(local_csv, comment="#")
        data.columns = data.columns.str.strip()
        if "lead_time" in data.columns and "lead_time_hours" not in data.columns:
            data["lead_time_hours"] = pd.to_timedelta(data["lead_time"]).dt.total_seconds() / 3600
    except Exception as e:
        print(f"Error loading CSV for {model}: {e}")
        return

    required_columns = [
        "init_time",
        "track_id",
        "sample",
        "lead_time_hours",
        "lat",
        "lon",
        "minimum_sea_level_pressure_hpa",
    ]
    missing_columns = [col for col in required_columns if col not in data.columns]
    if missing_columns:
        print(f"Error: Missing required columns in CSV for {model}: {missing_columns}")
        return

    os.makedirs("public/data", exist_ok=True)
    model_lower = model.lower()

    # Save cyclogenesis CSV and DAT
    shutil.copy(local_csv, f"public/data/{model_lower}_latest.csv")
    obfuscate_and_save(local_csv, f"public/data/{model_lower}_latest.dat")
    print(f"Saved model-specific latest CSV and DAT for {model}")

    # Backward compatibility: if WNV3, also write oper_latest for legacy consumers
    if model == "WNV3":
        shutil.copy(local_csv, "public/data/oper_latest.csv")
        obfuscate_and_save(local_csv, "public/data/oper_latest.dat")

    # Download corresponding paired (ensemble mean) CSV
    paired_url = latest_url.replace(
        "/ensemble/cyclogenesis/csv/", "/ensemble_mean/paired/csv/"
    ).replace("_cyclogenesis.csv", "_paired.csv")
    paired_local_csv = f"temp_data/{model}_{date_str}T{hour_str}_00_paired.csv"
    print(f"Downloading paired run for {model} with curl to: {paired_local_csv}")
    try:
        subprocess.run(["curl", "-L", "-f", "-o", paired_local_csv, paired_url], check=True)
        shutil.copy(paired_local_csv, f"public/data/{model_lower}_paired_latest.csv")
        obfuscate_and_save(paired_local_csv, f"public/data/{model_lower}_paired_latest.dat")
        if model == "WNV3":
            shutil.copy(paired_local_csv, "public/data/oper_paired_latest.csv")
            obfuscate_and_save(paired_local_csv, "public/data/oper_paired_latest.dat")
        print(f"Saved model-specific paired latest CSV and DAT for {model}")
    except Exception as e:
        print(f"Warning: Failed to download paired CSV for {model} from {paired_url}: {e}")


def main():
    models = ["FNV3P2", "FNV3P1", "WNV3"]
    found_models = []

    for model in models:
        try:
            date_str, hour_str = get_latest_run_datetime(model)
            url = (
                f"https://deepmind.google.com/science/weatherlab/download/cyclones/"
                f"{model}/ensemble/cyclogenesis/csv/{model}_{date_str}T{hour_str}_00_cyclogenesis.csv"
            )
            found_models.append((model, url, date_str, hour_str))
        except Exception as e:
            print(f"Notice: No run found for {model}: {e}")

    if not found_models:
        print("Error: No model datasets found for any target models.")
        raise SystemExit(1)

    print(f"Models found with data: {[(m[0], f'{m[2]}T{m[3]}:00') for m in found_models]}")
    for model, url, date_str, hour_str in found_models:
        fetch_and_save_model(model, url, date_str, hour_str)


if __name__ == "__main__":
    main()
