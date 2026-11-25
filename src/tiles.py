"""Render the annual vote-fraction rasters to XYZ "value tiles".

Each tile is a single-channel 8-bit PNG whose gray value is the ensemble vote
fraction scaled to 0–255, exactly as in the published GeoTIFFs. The browser
colors and thresholds the values, so one tile set serves every threshold.
A value of 0 (no model votes, or outside the prediction) is transparent.
"""

import json
import math
import os
import shutil
from pathlib import Path

import numpy as np
import PIL.Image
import rasterio
import rasterio.warp
import tqdm
import tqdm.contrib.concurrent
from rasterio.transform import Affine

from . import settings, zenodo


def tile_resolution(zoom: int) -> float:
    """Web Mercator metres per pixel at ``zoom``."""
    return 2 * settings.MERCATOR_HALF_WIDTH / (settings.TILE_SIZE * 2**zoom)


def tile_range(bounds: tuple[float, float, float, float], zoom: int) -> tuple[int, int, int, int]:
    """Inclusive-exclusive XYZ column and row range covering Web Mercator ``bounds``.

    >>> tile_range((0.0, -1.0, 1.0, 0.0), 1)
    (1, 1, 2, 2)
    """
    left, bottom, right, top = bounds
    span = tile_resolution(zoom) * settings.TILE_SIZE
    x0 = math.floor((left + settings.MERCATOR_HALF_WIDTH) / span)
    x1 = math.ceil((right + settings.MERCATOR_HALF_WIDTH) / span)
    y0 = math.floor((settings.MERCATOR_HALF_WIDTH - top) / span)
    y1 = math.ceil((settings.MERCATOR_HALF_WIDTH - bottom) / span)
    return x0, y0, x1, y1


def warp_to_tile_grid(source: Path) -> tuple[np.ndarray, int, int]:
    """Reproject a vote-fraction raster onto the max-zoom tile grid.

    Nearest-neighbour keeps the 31 discrete vote levels intact. Returns the
    array and the column/row of its upper-left tile.
    """
    zoom = settings.MAX_TILE_ZOOM
    with rasterio.open(source) as dataset:
        bounds = rasterio.warp.transform_bounds(dataset.crs, settings.WEB_MERCATOR, *dataset.bounds)
        x0, y0, x1, y1 = tile_range(bounds, zoom)
        resolution = tile_resolution(zoom)
        transform = Affine(
            resolution,
            0,
            x0 * settings.TILE_SIZE * resolution - settings.MERCATOR_HALF_WIDTH,
            0,
            -resolution,
            settings.MERCATOR_HALF_WIDTH - y0 * settings.TILE_SIZE * resolution,
        )
        warped = np.zeros(((y1 - y0) * settings.TILE_SIZE, (x1 - x0) * settings.TILE_SIZE), dtype="uint8")
        rasterio.warp.reproject(
            source=rasterio.band(dataset, 1),
            destination=warped,
            dst_transform=transform,
            dst_crs=settings.WEB_MERCATOR,
            resampling=rasterio.warp.Resampling.nearest,
            dst_nodata=0,
        )
    return warped, x0, y0


def downsample(values: np.ndarray, x0: int, y0: int) -> tuple[np.ndarray, int, int]:
    """Average 2×2 blocks for the next-coarser zoom, realigning to its tile grid.

    The mean vote fraction is used rather than the maximum, so coarse zooms show
    the same area-weighted picture as the paper's figures instead of inflating
    small crevasse fields.
    """
    pad_left = (x0 % 2) * settings.TILE_SIZE
    pad_top = (y0 % 2) * settings.TILE_SIZE
    height = values.shape[0] + pad_top
    width = values.shape[1] + pad_left
    padded = np.zeros(
        (height + height % (2 * settings.TILE_SIZE), width + width % (2 * settings.TILE_SIZE)), dtype="float32"
    )
    padded[pad_top : pad_top + values.shape[0], pad_left : pad_left + values.shape[1]] = values
    pooled = padded.reshape(padded.shape[0] // 2, 2, padded.shape[1] // 2, 2).mean(axis=(1, 3))
    return np.round(pooled).astype("uint8"), x0 // 2, y0 // 2


def write_tiles(values: np.ndarray, x0: int, y0: int, zoom: int, out_dir: Path) -> int:
    """Write the non-empty 256×256 tiles of ``values`` as ``{zoom}/{x}/{y}.png``."""
    size = settings.TILE_SIZE
    count = 0
    for row in range(values.shape[0] // size):
        for col in range(values.shape[1] // size):
            tile = values[row * size : (row + 1) * size, col * size : (col + 1) * size]
            if not tile.any():
                continue
            path = out_dir / str(zoom) / str(x0 + col) / f"{y0 + row}.png"
            path.parent.mkdir(parents=True, exist_ok=True)
            PIL.Image.fromarray(tile, mode="L").save(path, optimize=True)
            count += 1
    return count


def render_year(year: int, source: Path, force_redo: settings.ForceRedo = False) -> Path:
    """Render all zoom levels for one year into ``site/tiles/{year}``.

    The tile tree is written to a temporary sibling directory and renamed into
    place, so an interrupted run never leaves a partial tile set looking complete.
    """
    out_dir = settings.TILE_DIR / str(year)
    if out_dir.is_dir() and not force_redo:
        return out_dir

    temp_dir = settings.TILE_DIR / f"{year}.tmp"
    shutil.rmtree(temp_dir, ignore_errors=True)
    try:
        values, x0, y0 = warp_to_tile_grid(source)
        for zoom in range(settings.MAX_TILE_ZOOM, settings.MIN_TILE_ZOOM - 1, -1):
            write_tiles(values, x0, y0, zoom, temp_dir)
            if zoom > settings.MIN_TILE_ZOOM:
                values, x0, y0 = downsample(values, x0, y0)
        shutil.rmtree(out_dir, ignore_errors=True)
        os.replace(temp_dir, out_dir)
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)
    return out_dir


def render_all(force_redo: settings.ForceRedo = False, max_workers: int = 5) -> list[Path]:
    sources = zenodo.download()
    jobs = [(year, sources[f"crevasse_vote_fraction_{year}.tif"]) for year in settings.YEARS]
    return tqdm.contrib.concurrent.process_map(
        render_year,
        [year for year, _ in jobs],
        [path for _, path in jobs],
        [force_redo] * len(jobs),
        max_workers=max_workers,
        desc="Tiles",
    )


def write_index(year_dirs: list[Path]) -> Path:
    """List the tiles that exist, as ``{zoom: [[x, y], ...]}`` over the union of all years.

    The browser consults this instead of requesting (and 404ing on) empty sea tiles.
    """
    keys: set[tuple[int, int, int]] = set()
    for year_dir in year_dirs:
        for path in year_dir.rglob("*.png"):
            zoom, x = path.relative_to(year_dir).parts[:2]
            keys.add((int(zoom), int(x), int(path.stem)))
    index: dict[str, list[list[int]]] = {}
    for zoom, x, y in sorted(keys):
        index.setdefault(str(zoom), []).append([x, y])
    path = settings.SITE_DATA_DIR / "tiles.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    temp_path = path.with_name("tiles.tmp.json")
    try:
        temp_path.write_text(json.dumps(index, separators=(",", ":")))
        os.replace(temp_path, path)
    finally:
        temp_path.unlink(missing_ok=True)
    return path


if __name__ == "__main__":
    year_dirs = render_all()
    for path in year_dirs:
        print(path, sum(1 for _ in path.rglob("*.png")), "tiles")
    print(write_index(year_dirs))
