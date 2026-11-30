from fnv3_large_plotter import run_fnv3_forecast_plots


def main():
    run_fnv3_forecast_plots(
        forecast_days=15,
        max_lead_hours=360,
        output_prefix="fnv3_tropical_cyclone_15day_forecast",
        fallback_init_str="20250621T1200",
        copy_latest_csv=True,
        wps_fontsize=4,
    )


if __name__ == "__main__":
    main()
