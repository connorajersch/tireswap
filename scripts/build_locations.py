#!/usr/bin/env python3
"""Build backend/data/locations.csv from public GeoNames datasets.

The static site build precomputes recommendations for every location
in this CSV, so the file is committed to the repository while the raw downloads
are not.

Sources (all CC BY 4.0, https://www.geonames.org/):
  - https://download.geonames.org/export/zip/CA.zip         (Canadian FSA centroids)
  - https://download.geonames.org/export/dump/CA.zip         (Canadian populated places)
  - https://download.geonames.org/export/dump/admin1CodesASCII.txt

Usage:
  python3 scripts/build_locations.py [--cache-dir DIR] [--out PATH]
"""

from __future__ import annotations

import argparse
import csv
import io
import math
import os
import sys
import urllib.request
import zipfile
from pathlib import Path

POSTAL_URL = "https://download.geonames.org/export/zip/CA.zip"
DUMP_URL = "https://download.geonames.org/export/dump/CA.zip"
ADMIN1_URL = "https://download.geonames.org/export/dump/admin1CodesASCII.txt"

# GeoNames numeric admin1 codes for Canada, mapped to Canada Post province codes.
PROVINCE_BY_ADMIN1 = {
    "01": "AB",
    "02": "BC",
    "03": "MB",
    "04": "NB",
    "05": "NL",
    "07": "NS",
    "08": "ON",
    "09": "PE",
    "10": "QC",
    "11": "SK",
    "12": "YT",
    "13": "NT",
    "14": "NU",
}

# Populated-place feature codes we treat as cities. Excludes abandoned/historic
# places (PPLQ, PPLH, PPLW), sections (PPLX) and localities (PPLL).
CITY_FEATURE_CODES = {"PPL", "PPLC", "PPLA", "PPLA2", "PPLA3", "PPLA4", "PPLS"}
ALWAYS_KEEP_CODES = {"PPLC", "PPLA", "PPLA2", "PPLA3"}
MIN_POPULATION = 1000

OUT_HEADER = [
    "id",
    "city",
    "province",
    "postal_code",
    "lat",
    "lon",
    "population",
    "elevation",
]

# The dump marks a missing terrain height with this value.
MISSING_ELEVATION = -9999


def download(url: str, dest: Path) -> Path:
    if dest.exists() and dest.stat().st_size > 0:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    print(f"downloading {url}")
    tmp = dest.with_suffix(dest.suffix + ".part")
    with urllib.request.urlopen(url, timeout=120) as resp, open(tmp, "wb") as out:
        while chunk := resp.read(1 << 16):
            out.write(chunk)
    tmp.replace(dest)
    return dest


def read_zip_member(path: Path, suffix: str) -> str:
    with zipfile.ZipFile(path) as zf:
        # Both archives bundle readme.txt next to the data file, so take the
        # largest matching member instead of the first one.
        names = [n for n in zf.namelist() if n.endswith(suffix)]
        if not names:
            raise SystemExit(f"no member ending with {suffix!r} in {path}")
        name = max(names, key=lambda n: zf.getinfo(n).file_size)
        return zf.read(name).decode("utf-8")


def parse_elevation(row: list[str]) -> int | None:
    """Terrain height in metres (the dump's `dem` column), or None when missing."""
    try:
        elevation = int(row[16])
    except (IndexError, ValueError):
        return None
    return None if elevation == MISSING_ELEVATION else elevation


def add_fsa_elevations(cache: Path, fsas: list[dict]) -> None:
    """Give each postal area the height of its nearest populated place.

    The postal dataset has no heights of its own.
    """
    text = read_zip_member(download(DUMP_URL, cache / "ca_dump.zip"), "CA.txt")
    places: dict[tuple[int, int], list[tuple[float, float, int]]] = {}
    for line in text.splitlines():
        row = line.split("\t")
        if len(row) < 17 or row[6] != "P":
            continue
        elevation = parse_elevation(row)
        if elevation is None:
            continue
        lat, lon = float(row[4]), float(row[5])
        cell = (math.floor(lat), math.floor(lon))
        places.setdefault(cell, []).append((lat, lon, elevation))

    for fsa in fsas:
        lat, lon = fsa["lat"], fsa["lon"]
        shrink = math.cos(math.radians(lat))
        nearby = [
            place
            for i in (-1, 0, 1)
            for j in (-1, 0, 1)
            for place in places.get((math.floor(lat) + i, math.floor(lon) + j), [])
        ]
        if nearby:
            nearest = min(
                nearby,
                key=lambda p: (p[0] - lat) ** 2 + ((p[1] - lon) * shrink) ** 2,
            )
            fsa["elevation"] = nearest[2]


def load_fsas(cache: Path) -> list[dict]:
    text = read_zip_member(download(POSTAL_URL, cache / "ca_postal.zip"), ".txt")
    by_fsa: dict[str, dict] = {}
    duplicates = 0
    for row in csv.reader(io.StringIO(text), delimiter="\t"):
        # country, postal_code, place_name, admin1_name, admin1_code, ..., lat, lon, accuracy
        if len(row) < 11 or row[0] != "CA":
            continue
        fsa, place, province = row[1].strip().upper(), row[2].strip(), row[4].strip().upper()
        try:
            lat, lon = float(row[9]), float(row[10])
        except ValueError:
            continue
        if len(fsa) != 3 or province not in PROVINCE_BY_ADMIN1.values():
            continue
        total = lat + lon
        if total == 0.0:  # missing coordinates
            continue
        entry = {
            "id": f"f-{fsa.lower()}",
            "city": place,
            "province": province,
            "postal_code": fsa,
            "lat": lat,
            "lon": lon,
            "population": 0,
            "elevation": None,
        }
        if fsa in by_fsa:
            duplicates += 1
            # Keep the first (GeoNames orders rows consistently); prefer the entry
            # with a non-empty place name.
            if not by_fsa[fsa]["city"] and place:
                by_fsa[fsa] = entry
        else:
            by_fsa[fsa] = entry
    print(f"FSAs: {len(by_fsa)} unique, {duplicates} duplicate rows skipped")
    fsas = sorted(by_fsa.values(), key=lambda e: e["id"])
    add_fsa_elevations(cache, fsas)
    return fsas


def load_cities(cache: Path) -> list[dict]:
    text = read_zip_member(download(DUMP_URL, cache / "ca_dump.zip"), "CA.txt")
    best: dict[tuple[str, str], dict] = {}
    for line in text.splitlines():
        row = line.split("\t")
        # geonameid, name, asciiname, alternatenames, lat, lon, feature_class,
        # feature_code, country_code, cc2, admin1_code, ..., population, ...
        if len(row) < 15 or row[6] != "P" or row[8] != "CA":
            continue
        code = row[7]
        if code not in CITY_FEATURE_CODES:
            continue
        try:
            population = int(row[14] or 0)
            lat, lon = float(row[4]), float(row[5])
        except ValueError:
            continue
        if code not in ALWAYS_KEEP_CODES and population < MIN_POPULATION:
            continue
        province = PROVINCE_BY_ADMIN1.get(row[10].strip())
        name = row[1].strip()
        if not province or not name or (lat == 0.0 and lon == 0.0):
            continue
        entry = {
            "id": f"c-{row[0].strip()}",
            "city": name,
            "province": province,
            "postal_code": "",
            "lat": lat,
            "lon": lon,
            "population": population,
            "elevation": parse_elevation(row),
        }
        key = (name.casefold(), province)
        existing = best.get(key)
        if existing is None or entry["population"] > existing["population"]:
            best[key] = entry
    print(f"cities: {len(best)} unique populated places (pop >= {MIN_POPULATION} or admin seat)")
    return sorted(best.values(), key=lambda e: (e["province"], e["city"].casefold(), e["id"]))


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache-dir", default=str(root / "dist" / "geodata-cache"))
    parser.add_argument("--out", default=str(root / "backend" / "data" / "locations.csv"))
    args = parser.parse_args()

    cache = Path(args.cache_dir)
    locations = load_cities(cache) + load_fsas(cache)

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=OUT_HEADER)
        writer.writeheader()
        writer.writerows(locations)

    by_province: dict[str, int] = {}
    for entry in locations:
        by_province[entry["province"]] = by_province.get(entry["province"], 0) + 1
    print(f"wrote {len(locations)} locations to {out_path}")
    print("by province:", dict(sorted(by_province.items())))
    return 0


if __name__ == "__main__":
    sys.exit(main())
