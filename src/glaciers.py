"""Web data products: per-glacier records and compact glacier outlines.

Outputs:

- ``site/data/glaciers.json``: one record per glacier, ordered by decreasing
  area, with the Zenodo trend and annual-area columns. Areas in km², rates in
  km² yr⁻¹.
- ``site/data/outlines.json``: RGI7 outlines in the same order, as
  delta-encoded integer Web Mercator coordinates (see ``encode_ring``).
"""

import json
import os
from pathlib import Path
from typing import Final, TypedDict

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely

from . import settings, zenodo

# Outline quantum in Web Mercator metres; ~2 m on the ground at 78°N.
OUTLINE_QUANTUM_M: Final = 10.0


class SurgeEvent(TypedDict):
    onset: str
    term: str


class GlacierRecord(TypedDict):
    id: str
    name: str | None
    area: float
    slope: float
    slopeLow: float
    slopeHigh: float
    significant: bool
    surgePeriod: str
    surges: list[SurgeEvent]
    median: list[float]
    low: list[float]
    high: list[float]


def round4(value: float) -> float:
    return round(float(value), 4)


def surge_events(onset: str | float, term: str | float) -> list[SurgeEvent]:
    """Pair the semicolon-separated onset and termination years of the surge database.

    >>> surge_events("1991;2017", "1995; n/a")
    [{'onset': '1991', 'term': '1995'}, {'onset': '2017', 'term': 'n/a'}]
    >>> surge_events("Not observed", "Not observed")
    []
    """
    if not isinstance(onset, str) or onset.strip() in {"", "n/a", "Not observed"}:
        return []
    onsets = [part.strip() for part in onset.split(";")]
    terms = [part.strip() for part in term.split(";")] if isinstance(term, str) else []
    terms += ["n/a"] * (len(onsets) - len(terms))
    return [SurgeEvent(onset=o, term=t) for o, t in zip(onsets, terms, strict=False)]


def encode_ring(ring: shapely.LinearRing) -> list[int]:
    """Flatten a Web Mercator ring to ``[x0, y0, dx1, dy1, ...]`` in ``OUTLINE_QUANTUM_M`` units.

    Deltas are taken between quantized positions so rounding error does not accumulate.
    The closing vertex is dropped.

    >>> encode_ring(shapely.LinearRing([(0, 0), (100, 0), (100, 52), (0, 0)]))
    [0, 0, 10, 0, 0, 5]
    """
    # Source polygons carry a Z coordinate; keep only x and y.
    coords = np.round(np.asarray(ring.coords)[:-1, :2] / OUTLINE_QUANTUM_M).astype(np.int64)
    deltas = np.diff(coords, axis=0, prepend=np.zeros((1, 2), dtype=np.int64))
    return deltas.ravel().tolist()


def write_json_atomic(data: object, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp_path = path.with_name(f"{path.stem}.tmp{path.suffix}")
    try:
        temp_path.write_text(json.dumps(data, separators=(",", ":"), ensure_ascii=False))
        os.replace(temp_path, path)
    finally:
        temp_path.unlink(missing_ok=True)


def build_glaciers(force_redo: settings.ForceRedo = False) -> tuple[Path, Path]:
    records_path = settings.SITE_DATA_DIR / "glaciers.json"
    outlines_path = settings.SITE_DATA_DIR / "outlines.json"
    if records_path.is_file() and outlines_path.is_file() and not force_redo:
        return records_path, outlines_path

    sources = zenodo.download()
    trends = pd.read_csv(sources["glacier_trends.csv"]).sort_values("area_km2", ascending=False)
    annual = pd.read_csv(sources["glacier_annual_area.csv"]).sort_values(["rgi_id", "year"])
    if set(annual.year.unique()) != set(settings.YEARS):
        raise RuntimeError(f"Annual table years {sorted(annual.year.unique())} != {settings.YEARS}")
    by_glacier = annual.groupby("rgi_id")

    database = gpd.read_file(f"zip://{zenodo.surge_database()}!{settings.SURGE_DB_MEMBER}")
    database = database.set_index("rgi_id").loc[trends.rgi_id]
    if database.geom_type.ne("Polygon").any():
        raise RuntimeError("Expected single-part RGI7 polygons; the outline encoding assumes it")

    records: list[GlacierRecord] = []
    for row in trends.itertuples():
        series = by_glacier.get_group(row.rgi_id)
        records.append(
            GlacierRecord(
                id=row.rgi_id,
                name=row.glac_name if isinstance(row.glac_name, str) else None,
                area=round4(row.area_km2),
                slope=round4(row.slope_km2_yr),
                slopeLow=round4(row.slope_km2_yr_low),
                slopeHigh=round4(row.slope_km2_yr_high),
                significant=bool(row.significant),
                surgePeriod=str(row.surge_period),
                # Only dated surges are shown, from the Zenodo table, which carries the
                # project's documented corrections to the surge database.
                surges=surge_events(row.S_Onset, row.S_Term),
                median=[round4(v) for v in series.visible_crevasse_area_km2],
                low=[round4(v) for v in series.visible_crevasse_area_km2_low],
                high=[round4(v) for v in series.visible_crevasse_area_km2_high],
            )
        )

    outlines = (
        database.geometry.to_crs("EPSG:32633")
        .simplify(settings.OUTLINE_TOLERANCE_M)
        .to_crs(settings.WEB_MERCATOR)
        .normalize()
    )
    encoded = [[encode_ring(polygon.exterior), *map(encode_ring, polygon.interiors)] for polygon in outlines]

    write_json_atomic(records, records_path)
    write_json_atomic({"quantum": OUTLINE_QUANTUM_M, "outlines": encoded}, outlines_path)
    return records_path, outlines_path


def build_meta() -> Path:
    path = settings.SITE_DATA_DIR / "meta.json"
    write_json_atomic(
        {
            "years": list(settings.YEARS),
            "maxNativeZoom": settings.MAX_TILE_ZOOM,
            "minNativeZoom": settings.MIN_TILE_ZOOM,
            "zenodoDoi": settings.ZENODO_CONCEPT_DOI,
            "paperDoi": settings.PAPER_DOI,
        },
        path,
    )
    return path


if __name__ == "__main__":
    print(build_glaciers(force_redo="self"))
    print(build_meta())
