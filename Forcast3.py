from fnv3_large_plotter import run_fnv3_forecast_plots


def main():
    run_fnv3_forecast_plots(
        forecast_days=5,
        max_lead_hours=120,
        output_prefix="fnv3_tropical_cyclone_5day_forecast",
        fallback_init_str="20250728T0953",
        copy_latest_csv=False,
        wps_fontsize=4,
    )


if __name__ == "__main__":
    main()
