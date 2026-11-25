"""Project-wide paths, sources and rendering constants."""

from pathlib import Path
from typing import Final, Literal, TypeAlias

ForceRedo: TypeAlias = Literal[False, "self", "all"]

PROJECT_DIR: Final = Path(__file__).resolve().parent.parent
CACHE_DIR: Final = PROJECT_DIR / "cache"
SITE_DIR: Final = PROJECT_DIR / "site"
SITE_DATA_DIR: Final = SITE_DIR / "data"
TILE_DIR: Final = SITE_DIR / "tiles"

# Zenodo record of "Annual visible crevasse extent of Svalbard glaciers, 2017–2025".
ZENODO_RECORD_ID: Final = 23344781
ZENODO_CONCEPT_DOI: Final = "10.5281/zenodo.23344779"
PAPER_DOI: Final = "10.5194/egusphere-2026-6305"
YEARS: Final = tuple(range(2017, 2026))

# Svalbard surge database (Harcourt et al., 2026), concept DOI 10.5281/zenodo.14229559,
# pinned to the 2026-10-24 release. Only its RGI7 outline geometry and IDs are used.
SURGE_DB_RECORD_ID: Final = 23622729
SURGE_DB_ARCHIVE: Final = "RGI_V7_Surge_Database.zip"
SURGE_DB_MEMBER: Final = "RGI2000-v7.0-G-07_svalbard_jan_mayen_Surge_Database.shp"

WEB_MERCATOR: Final = "EPSG:3857"
# Half the Web Mercator world width in metres.
MERCATOR_HALF_WIDTH: Final = 20037508.342789244
TILE_SIZE: Final = 256
# z10 is ~32 m ground resolution at 78°N, the first zoom finer than the 50 m source grid.
MAX_TILE_ZOOM: Final = 10
MIN_TILE_ZOOM: Final = 5

# Outline simplification tolerance in metres (EPSG:32633). Well below the 50 m raster grid.
OUTLINE_TOLERANCE_M: Final = 20.0
