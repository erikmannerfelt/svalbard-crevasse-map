"""Download published records from Zenodo into the source cache.

Two records are used, each pinned to a specific version so a rebuild is reproducible:

- the crevasse dataset (``settings.ZENODO_RECORD_ID``): rasters and glacier tables;
- the Svalbard surge database (``settings.SURGE_DB_RECORD_ID``): RGI7 outlines.
"""

import hashlib
import json
import os
import urllib.request
from pathlib import Path
from typing import TypedDict

import tqdm

from . import settings


class ZenodoFile(TypedDict):
    key: str
    checksum: str
    url: str


def crevasse_keys() -> frozenset[str]:
    """Files the site is built from; the 5 GB per-model archive is not needed."""
    rasters = {f"crevasse_vote_fraction_{year}.tif" for year in settings.YEARS}
    return frozenset(rasters | {"glacier_trends.csv", "glacier_annual_area.csv"})


def list_files(record_id: int, keys: frozenset[str]) -> list[ZenodoFile]:
    url = f"https://zenodo.org/api/records/{record_id}"
    with urllib.request.urlopen(url, timeout=60) as response:
        record = json.load(response)
    files = [
        ZenodoFile(key=f["key"], checksum=f["checksum"], url=f["links"]["self"])
        for f in record["files"]
        if f["key"] in keys
    ]
    missing = keys - {f["key"] for f in files}
    if missing:
        raise RuntimeError(f"Zenodo record {record_id} lacks {sorted(missing)}")
    return files


def md5(path: Path) -> str:
    digest = hashlib.md5()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def download_record(record_id: int, keys: frozenset[str], refresh_download: bool = False) -> dict[str, Path]:
    """Fetch ``keys`` from a Zenodo record, verifying Zenodo's MD5 checksums.

    Files are cached under ``cache/zenodo/{record_id}/`` and re-used while their
    checksum matches. Returns a mapping from published file name to local path.
    """
    out_dir = settings.CACHE_DIR / "zenodo" / str(record_id)
    out_dir.mkdir(parents=True, exist_ok=True)
    paths: dict[str, Path] = {}
    for entry in tqdm.tqdm(list_files(record_id, keys), desc=f"Zenodo {record_id}"):
        path = out_dir / entry["key"]
        expected = entry["checksum"].removeprefix("md5:")
        if path.is_file() and not refresh_download and md5(path) == expected:
            paths[entry["key"]] = path
            continue
        temp_path = path.with_name(f"{path.stem}.tmp{path.suffix}")
        try:
            urllib.request.urlretrieve(entry["url"], temp_path)
            if md5(temp_path) != expected:
                raise RuntimeError(f"Checksum mismatch for {entry['key']} in record {record_id}")
            os.replace(temp_path, path)
        finally:
            temp_path.unlink(missing_ok=True)
        paths[entry["key"]] = path
    return paths


def download(refresh_download: bool = False) -> dict[str, Path]:
    """The crevasse dataset's rasters and tables."""
    return download_record(settings.ZENODO_RECORD_ID, crevasse_keys(), refresh_download)


def surge_database(refresh_download: bool = False) -> Path:
    """The zipped surge-database shapefile, which carries the RGI7 outline geometry."""
    key = settings.SURGE_DB_ARCHIVE
    return download_record(settings.SURGE_DB_RECORD_ID, frozenset({key}), refresh_download)[key]


if __name__ == "__main__":
    for name, path in download().items():
        print(name, path)
    print(surge_database())
