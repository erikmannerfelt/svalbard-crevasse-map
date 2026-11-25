"""Download the published crevasse dataset from Zenodo into the source cache."""

import hashlib
import json
import os
import urllib.request
from pathlib import Path
from typing import TypedDict

import tqdm

from . import settings

ZENODO_DIR = settings.CACHE_DIR / "zenodo"


class ZenodoFile(TypedDict):
    key: str
    size: int
    checksum: str
    url: str


def wanted_keys() -> frozenset[str]:
    """Files the site is built from; the 5 GB per-model archive is not needed."""
    rasters = {f"crevasse_vote_fraction_{year}.tif" for year in settings.YEARS}
    return frozenset(rasters | {"glacier_trends.csv", "glacier_annual_area.csv"})


def list_files() -> list[ZenodoFile]:
    url = f"https://zenodo.org/api/records/{settings.ZENODO_RECORD_ID}"
    with urllib.request.urlopen(url, timeout=60) as response:
        record = json.load(response)
    return [
        ZenodoFile(key=f["key"], size=f["size"], checksum=f["checksum"], url=f["links"]["self"])
        for f in record["files"]
        if f["key"] in wanted_keys()
    ]


def md5(path: Path) -> str:
    digest = hashlib.md5()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def download(refresh_download: bool = False) -> dict[str, Path]:
    """Fetch the record's rasters and tables, verifying Zenodo's MD5 checksums.

    Returns a mapping from published file name to local path.
    """
    ZENODO_DIR.mkdir(parents=True, exist_ok=True)
    paths: dict[str, Path] = {}
    files = list_files()
    missing = wanted_keys() - {f["key"] for f in files}
    if missing:
        raise RuntimeError(f"Zenodo record {settings.ZENODO_RECORD_ID} lacks {sorted(missing)}")

    for entry in tqdm.tqdm(files, desc="Zenodo"):
        path = ZENODO_DIR / entry["key"]
        expected = entry["checksum"].removeprefix("md5:")
        if path.is_file() and not refresh_download and md5(path) == expected:
            paths[entry["key"]] = path
            continue
        temp_path = path.with_name(f"{path.stem}.tmp{path.suffix}")
        try:
            urllib.request.urlretrieve(entry["url"], temp_path)
            if md5(temp_path) != expected:
                raise RuntimeError(f"Checksum mismatch for {entry['key']}")
            os.replace(temp_path, path)
        finally:
            temp_path.unlink(missing_ok=True)
        paths[entry["key"]] = path
    return paths


if __name__ == "__main__":
    for name, path in download().items():
        print(name, path)
