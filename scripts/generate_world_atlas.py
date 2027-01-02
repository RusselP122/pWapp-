"""Generate a compact vector world atlas JSON for our interactive Forecast canvas map.

Uses Cartopy's cached Natural Earth 50m land & border shapefiles.
Preserves sharper detail across our primary Western Pacific extent (105..155E, 0..40N).
Output: public/data/world_atlas.json with keys:
  - coast:   list of polygon rings [[lon, lat], ...]
  - borders: list of polyline strings [[lon, lat], ...]
"""

from __future__ import annotations

import json
from pathlib import Path

import cartopy.io.shapereader as shpreader
from shapely.geometry import LineString, MultiLineString, MultiPolygon, Polygon, box

OUTPUT_PATH = Path(__file__).resolve().parent.parent / "public" / "data" / "world_atlas.json"

# Higher-detail bounding box matching our Forcast.py Western Pacific extent
WP_BOX = box(105.0, 0.0, 155.0, 40.0)

GLOBAL_SIMPLIFY_TOL = 0.12
WP_SIMPLIFY_TOL = 0.03
GLOBAL_MIN_AREA = 0.02
WP_MIN_AREA = 0.004


def round_coords(coords) -> list[list[float]]:
    out: list[list[float]] = []
    prev: list[float] | None = None
    for pt in coords:
        x = round(float(pt[0]), 2)
        y = round(float(pt[1]), 2)
        if prev is not None and x == prev[0] and y == prev[1]:
            continue
        pair = [x, y]
        out.append(pair)
        prev = pair
    return out


def iter_polygons(geom):
    if isinstance(geom, Polygon):
        yield geom
    elif isinstance(geom, MultiPolygon):
        for g in geom.geoms:
            if isinstance(g, Polygon):
                yield g


def iter_lines(geom):
    if isinstance(geom, LineString):
        yield geom
    elif isinstance(geom, MultiLineString):
        for g in geom.geoms:
            if isinstance(g, LineString):
                yield g


def extract_coast(land_shp: str) -> list[list[list[float]]]:
    rings: list[list[list[float]]] = []
    reader = shpreader.Reader(land_shp)
    for geom in reader.geometries():
        for poly in iter_polygons(geom):
            if poly.is_empty:
                continue
            in_wp = poly.intersects(WP_BOX)
            min_area = WP_MIN_AREA if in_wp else GLOBAL_MIN_AREA
            tol = WP_SIMPLIFY_TOL if in_wp else GLOBAL_SIMPLIFY_TOL
            if poly.area < min_area:
                continue
            simp = poly.simplify(tol, preserve_topology=True)
            for sp in iter_polygons(simp):
                if sp.is_empty or sp.area < min_area:
                    continue
                ext = round_coords(sp.exterior.coords)
                if len(ext) >= 4:
                    rings.append(ext)
                for interior in sp.interiors:
                    hole = round_coords(interior.coords)
                    if len(hole) >= 4:
                        rings.append(hole)
    return rings


def extract_borders(border_shp: str) -> list[list[list[float]]]:
    lines: list[list[list[float]]] = []
    reader = shpreader.Reader(border_shp)
    for geom in reader.geometries():
        for line in iter_lines(geom):
            if line.is_empty:
                continue
            tol = WP_SIMPLIFY_TOL if line.intersects(WP_BOX) else GLOBAL_SIMPLIFY_TOL
            simp = line.simplify(tol, preserve_topology=False)
            for sl in iter_lines(simp):
                pts = round_coords(sl.coords)
                if len(pts) >= 2:
                    lines.append(pts)
    return lines


def main() -> None:
    land_shp = shpreader.natural_earth(resolution="50m", category="physical", name="land")
    border_shp = shpreader.natural_earth(
        resolution="50m", category="cultural", name="admin_0_boundary_lines_land"
    )

    coast = extract_coast(land_shp)
    borders = extract_borders(border_shp)

    payload = {
        "coast": coast,
        "borders": borders,
    }

    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    with OUTPUT_PATH.open("w", encoding="utf-8") as fh:
        json.dump(payload, fh, separators=(",", ":"))

    size_kb = OUTPUT_PATH.stat().st_size / 1024
    print(
        f"Wrote {OUTPUT_PATH} ({size_kb:.1f} KB): "
        f"{len(coast)} coast rings, {len(borders)} borders"
    )


if __name__ == "__main__":
    main()
