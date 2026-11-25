# Svalbard Crevasse Map

Static website showing annual maps of visible crevasses on Svalbard glaciers,
2017–2025, from Mannerfelt and Schellenberger
([doi:10.5194/egusphere-2026-6305](https://doi.org/10.5194/egusphere-2026-6305)).
Live at <https://erikmannerfelt.github.io/svalbard-crevasse-map/>. Everything under
`site/` is static and is deployed to GitHub Pages by
`.github/workflows/pages.yml` on every push to `main`.

## Build

```sh
just build    # download sources, render tiles and data products (~1 min)
just serve    # http://localhost:8081
just check    # ruff + doctests
```

`just build` downloads its inputs into `cache/` (gitignored), verifying checksums:

| Source | Used for |
| --- | --- |
| Zenodo record [23344781](https://doi.org/10.5281/zenodo.23344779): `crevasse_vote_fraction_{year}.tif`, `glacier_trends.csv`, `glacier_annual_area.csv` | Map tiles, glacier panel |
| Svalbard surge database (Harcourt et al., 2026), [doi:10.5281/zenodo.14229559](https://doi.org/10.5281/zenodo.14229559), pinned to record 23622729 | RGI 7.0 glacier outlines |

## Outputs (`site/`)

- `tiles/{year}/{z}/{x}/{y}.png`: single-channel "value tiles", zooms 5–10.
  Gray value = ensemble vote fraction × 255, as in the GeoTIFFs; 0 is
  transparent. z10 (~32 m at 78°N) is the first zoom finer than the 50 m grid;
  coarser zooms average 2×2 blocks. The browser applies `YlOrRd` and the
  threshold, so one tile set serves every threshold. ~29 MB per year.
- `data/tiles.json`: which tiles exist, so empty sea is never requested.
- `data/glaciers.json`: per-glacier records (trend, annual areas, surge
  record), largest glacier first.
- `data/outlines.json`: RGI7 outlines in the same order, simplified at 20 m
  and delta-encoded as integer Web Mercator coordinates (10 m quantum);
  ~0.5 MB gzipped. Fetched shortly after load and used to hit-test taps, so
  any glacier can be selected; the outline toggle only draws them all.

## Front end

Plain HTML/JS with Leaflet 1.9.4 from cdnjs; no build step. URL hash keeps
year (`y`), threshold in models out of 30 (`t`), view (`v`), outlines (`o`)
and the selected glacier (`g`). Keys: ←/→ year, space play.

## License

The code is MIT licensed (see `LICENSE`). The data products in `site/tiles/`
and `site/data/` are derived from the crevasse dataset and the surge database,
both CC BY 4.0; cite them as listed above. The basemap is served by the
Norwegian Polar Institute under its own terms.
