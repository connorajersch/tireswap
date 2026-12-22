#!/usr/bin/env python3
"""Build backend/data/postal_towns.csv: which listed towns a postal code belongs to.

Every row maps a postal code to one or more ids from backend/data/locations.csv, best
match first. Rows are either the first three characters ("N0R") or, in rural areas where
three characters cover many towns, a full code ("N0R1B0"). City codes are listed by
their first three characters only, because the rest rarely changes the town.

A place too small to be in locations.csv resolves to its municipality and the listed
towns closest to it. Where no listed town is close, the row points at the postal area
itself ("f-x0a").

Sources (all CC BY 4.0, https://www.geonames.org/):
  - https://download.geonames.org/export/zip/CA_full.csv.zip  (town of each full code)
  - https://download.geonames.org/export/dump/CA.zip          (where those towns are)

Run it after scripts/build_locations.py:
  python3 scripts/build_postal_towns.py [--cache-dir DIR]
"""

from __future__ import annotations

import argparse
import csv
import math
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path
from statistics import median
from typing import NamedTuple

from build_locations import (
    DUMP_URL,
    PROVINCE_BY_ADMIN1,
    download,
    read_zip_member,
)

POSTAL_FULL_URL = "https://download.geonames.org/export/zip/CA_full.csv.zip"

# How far a town may be from its postal code before a shared name is a coincidence.
# Rural codes only carry the middle of a postal area that can be very large.
MAX_URBAN_KM = 40
MAX_RURAL_KM = 250
# Within one rural area, a match this many times farther out than usual is a namesake.
OUTLIER_FACTOR = 3
OUTLIER_FLOOR_KM = 60
# Beyond this, a listed town says little about the weather, so use the postal area.
MAX_NEARBY_KM = 60
NEARBY_COUNT = 3
# Share of a city postal area a town needs before it is offered.
MIN_URBAN_SHARE = 0.1

TORONTO = "c-6167865"
TORONTO_ADMIN2 = "3520"

HISTORIC_CODES = {"PPLH", "PPLQ", "PPLW"}


class Town(NamedTuple):
    id: str
    name: str
    province: str
    lat: float
    lon: float
    population: int


class Place(NamedTuple):
    id: str
    lat: float
    lon: float
    settlement: bool
    municipality: tuple[str, str, str] | None


def fold(name: str) -> str:
    """Compare names without accents, case, punctuation or Saint/St differences."""
    text = unicodedata.normalize("NFD", name)
    text = "".join(c for c in text if not unicodedata.combining(c)).lower()
    text = re.sub(r"\bsaint\b", "st", text)
    text = re.sub(r"\bsainte\b", "ste", text)
    return re.sub(r"[^a-z0-9]", "", text)


def km_between(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    x = math.radians(lon2 - lon1) * math.cos(math.radians((lat1 + lat2) / 2))
    y = math.radians(lat2 - lat1)
    return 6371 * math.hypot(x, y)


def is_rural(fsa: str) -> bool:
    return fsa[1] == "0"


def load_towns(path: Path) -> tuple[list[Town], dict[str, Town]]:
    """The listed towns, and the postal areas by their first three characters."""
    towns, areas = [], {}
    with open(path, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            town = Town(
                row["id"],
                row["city"],
                row["province"],
                float(row["lat"]),
                float(row["lon"]),
                int(row["population"] or 0),
            )
            if row["postal_code"]:
                areas[row["postal_code"]] = town
            else:
                towns.append(town)
    return towns, areas


def load_places(cache: Path) -> tuple[dict[tuple[str, str], list[Place]], dict[str, Place]]:
    """Every settlement and municipality in Canada, by (province, name) and by id."""
    by_name: dict[tuple[str, str], list[Place]] = defaultdict(list)
    by_id: dict[str, Place] = {}
    text = read_zip_member(download(DUMP_URL, cache / "ca_dump.zip"), "CA.txt")
    for line in text.splitlines():
        row = line.split("\t")
        province = PROVINCE_BY_ADMIN1.get(row[10])
        settlement = row[6] == "P" and row[7] not in HISTORIC_CODES
        if not province or not (settlement or row[7] in {"ADM2", "ADM3"}):
            continue
        place = Place(
            f"c-{row[0]}",
            float(row[4]),
            float(row[5]),
            settlement,
            (province, row[11], row[12]) if row[12] else None,
        )
        by_id[place.id] = place
        for name in {fold(n) for n in (row[1], row[2], *row[3].split(",")) if n}:
            by_name[province, name].append(place)
    return by_name, by_id


class Resolver:
    def __init__(self, towns: list[Town], areas: dict[str, Town], cache: Path):
        self.towns = towns
        self.areas = areas
        self.by_id = {town.id: town for town in towns}
        self.places, places_by_id = load_places(cache)
        self.by_name: dict[tuple[str, str], list[Town]] = defaultdict(list)
        self.by_municipality: dict[tuple[str, str, str], list[Town]] = defaultdict(list)
        for town in towns:
            self.by_name[town.province, fold(town.name)].append(town)
            place = places_by_id.get(town.id)
            if place and place.municipality:
                self.by_municipality[place.municipality].append(town)

    def nearby(self, province: str, lat: float, lon: float) -> list[Town]:
        """The closest towns in the same province, since winter tire rules differ."""
        ranked = sorted(
            (km_between(lat, lon, t.lat, t.lon), t)
            for t in self.towns
            if t.province == province
        )
        return [town for km, town in ranked[:NEARBY_COUNT] if km <= MAX_NEARBY_KM]

    def locate(self, province: str, name: str, lat: float, lon: float, limit: float):
        """The listed town with this name, else the unlisted place, else None."""
        close = lambda item: km_between(lat, lon, item.lat, item.lon)  # noqa: E731
        listed = [t for t in self.by_name[province, fold(name)] if close(t) <= limit]
        if listed:
            return min(listed, key=close)
        places = [p for p in self.places[province, fold(name)] if close(p) <= limit]
        return min(places, key=lambda p: (not p.settlement, close(p)), default=None)

    def municipality_town(self, place: Place) -> Town | None:
        if not place.municipality:
            return None
        if place.municipality[1] == TORONTO_ADMIN2:
            return self.by_id[TORONTO]
        towns = self.by_municipality.get(place.municipality, [])
        return max(towns, key=lambda t: t.population, default=None)

    def towns_around(self, province: str, place: Place, area: Town | None) -> list[Town]:
        """Its municipality, then the closest towns, else the postal area itself."""
        home = self.municipality_town(place)
        found = [home] if home else []
        found += [t for t in self.nearby(province, place.lat, place.lon) if t not in found]
        return found[:NEARBY_COUNT] or ([area] if area else [])


def group_by_name(codes: list[tuple]) -> dict[tuple[str, str], tuple[list[str], float, float]]:
    """(province, town name) -> its codes and their average position."""
    groups: dict[tuple[str, str], list[tuple]] = defaultdict(list)
    for code, name, province, lat, lon in codes:
        groups[province, name].append((code, lat, lon))
    return {
        key: (
            [code for code, _, _ in rows],
            sum(lat for _, lat, _ in rows) / len(rows),
            sum(lon for _, _, lon in rows) / len(rows),
        )
        for key, rows in groups.items()
    }


def urban_area(resolver: Resolver, area: Town | None, codes: list[tuple]) -> list[Town]:
    """The towns sharing a city postal area, best first."""
    label = fold(area.name) if area else ""
    counts: Counter[Town] = Counter()
    for (province, name), (members, lat, lon) in group_by_name(codes).items():
        # A few codes have bad coordinates; trust a name the area itself carries.
        limit = MAX_RURAL_KM if fold(name) in label else MAX_URBAN_KM
        found = resolver.locate(province, name, lat, lon, limit)
        if isinstance(found, Place):
            found = resolver.municipality_town(found)
        found = found or next(iter(resolver.nearby(province, lat, lon)), None)
        if found:
            counts[found] += len(members)

    total = sum(counts.values())
    options = [town for town, n in counts.most_common() if n >= total * MIN_URBAN_SHARE]
    # GeoNames files most of N9J under Windsor but calls the area "La Salle West". When
    # the two disagree, offer the town the area is named after first.
    if options and fold(options[0].name) not in label:
        named = [town for town in counts if fold(town.name) in label][:1]
        options = named + [town for town in options if town not in named]
    return options


def rural_area(
    resolver: Resolver, area: Town | None, codes: list[tuple]
) -> tuple[list[Town], dict[str, list[Town]]]:
    """The towns in a rural postal area, plus the towns for each of its full codes."""
    located = []
    for (province, name), (members, lat, lon) in group_by_name(codes).items():
        found = resolver.locate(province, name, lat, lon, MAX_RURAL_KM)
        if found:
            km = km_between(lat, lon, found.lat, found.lon)
            located.append((province, found, members, km))
    if not located:
        return [], {}

    limit = max(OUTLIER_FACTOR * median(km for *_, km in located), OUTLIER_FLOOR_KM)
    exact: set[Town] = set()
    around: set[Town] = set()
    by_code: dict[str, list[Town]] = {}
    for province, found, members, km in located:
        if km > limit:
            continue
        if isinstance(found, Town):
            towns = [found]
            exact.add(found)
        else:
            towns = resolver.towns_around(province, found, area)
            around.update(towns[:1])
        for code in members:
            # A few codes serve two towns; offer both.
            by_code[code] = list(dict.fromkeys(by_code.get(code, []) + towns))

    def largest_first(towns: set[Town]) -> list[Town]:
        return sorted(towns, key=lambda t: (-t.population, t.name))

    return largest_first(exact) + largest_first(around - exact), by_code


def build(resolver: Resolver, rows: list[list[str]]) -> dict[str, list[str]]:
    by_fsa: dict[str, list[tuple]] = defaultdict(list)
    for row in rows:
        code, name, province = row[1].replace(" ", ""), row[2], row[4]
        by_fsa[code[:3]].append((code, name, province, float(row[9]), float(row[10])))

    result: dict[str, list[Town]] = {}
    for fsa in by_fsa.keys() | resolver.areas.keys():
        area = resolver.areas.get(fsa)
        codes = by_fsa.get(fsa, [])
        if is_rural(fsa):
            options, by_code = rural_area(resolver, area, codes)
            result.update(by_code)
        else:
            options = urban_area(resolver, area, codes)
        if options or area:
            result[fsa] = options or [area]
    return {code: [town.id for town in towns] for code, towns in sorted(result.items())}


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    data = root / "backend" / "data"
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache-dir", default=str(root / "dist" / "geodata-cache"))
    parser.add_argument("--locations", default=str(data / "locations.csv"))
    parser.add_argument("--out", default=str(data / "postal_towns.csv"))
    args = parser.parse_args()

    cache = Path(args.cache_dir)
    towns, areas = load_towns(Path(args.locations))
    archive = download(POSTAL_FULL_URL, cache / "ca_postal_full.zip")
    rows = [line.split("\t") for line in read_zip_member(archive, ".txt").splitlines()]
    result = build(Resolver(towns, areas, cache), rows)

    with open(args.out, "w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(["postal_code", "location_ids"])
        writer.writerows((code, " ".join(ids)) for code, ids in result.items())

    areas_written = sum(len(code) == 3 for code in result)
    print(f"wrote {areas_written} postal areas and {len(result) - areas_written} rural codes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
