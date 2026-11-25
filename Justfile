# Build every web data product from the Zenodo record and the NPI coastlines.
build: tiles data

tiles:
    python -m src.tiles

data:
    python -m src.glaciers

serve port="8081":
    cd site && python -m http.server {{port}}

check:
    ruff check .
    ruff format --check .
    python -m pytest -q
