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

# RGI7 geometry with the Harcourt et al. (2026) surge attributes, from the analysis repo's
# offline input bundle. Only the outline geometry and ID are used here.
RGI_SOURCE: Final = (
    PROJECT_DIR.parent
    / "crevasses_svalbard/input/RGI_V7_Surge_Database.zip"
    / "RGI_V7_Surge_Database/RGI2000-v7.0-G-07_svalbard_jan_mayen_Surge_Database.shp"
)

WEB_MERCATOR: Final = "EPSG:3857"
# Half the Web Mercator world width in metres.
MERCATOR_HALF_WIDTH: Final = 20037508.342789244
TILE_SIZE: Final = 256
# z10 is ~32 m ground resolution at 78°N, the first zoom finer than the 50 m source grid.
MAX_TILE_ZOOM: Final = 10
MIN_TILE_ZOOM: Final = 5

# Outline simplification tolerance in metres (EPSG:32633). Well below the 50 m raster grid.
OUTLINE_TOLERANCE_M: Final = 20.0
