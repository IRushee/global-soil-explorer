"""Correctness audit script validating API against Application, Repository, SQLite, and MDB."""

import csv
import io
import logging
import random
import sqlite3
import subprocess
import sys
from pathlib import Path

from backend.api.app import app
from backend.application.service import ApplicationService
from backend.domain import Coordinate
from backend.repository.sqlite_repository import SQLiteSoilObservationRepository
from backend.spatial.raster_lookup import BILRasterSpatialLookupService
from fastapi.testclient import TestClient

logging.getLogger("httpx").setLevel(logging.WARNING)

PROJECT_ROOT = Path(__file__).resolve().parent.parent
RAW_RASTER_DIR = PROJECT_ROOT / "data" / "raw" / "hwsd"
MDB_PATH = RAW_RASTER_DIR / "HWSD2.mdb"
DB_PATH = PROJECT_ROOT / "data" / "output" / "hwsd.db"
BIL_PATH = RAW_RASTER_DIR / "HWSD2.bil"
BILZ_PATH = PROJECT_ROOT / "data" / "output" / "HWSD2.bilz"
HDR_PATH = RAW_RASTER_DIR / "HWSD2.hdr"

HTTP_200 = 200
HTTP_204 = 204
NUM_SAMPLES = 1000
NUM_COASTLINE = 100
PIXEL_SIZE = 0.0083333
MIN_LAT, MAX_LAT = -90.0, 90.0
MIN_LON, MAX_LON = -180.0, 180.0

MDB_LAYERS_CACHE: dict[int, list[dict[str, str]]] = {}


def preload_mdb_layers(mdb_path: Path) -> None:
    """Preload all layers from HWSD2_LAYERS in the MDB into memory cache."""
    if not mdb_path.exists():
        return
    print("Preloading HWSD2_LAYERS from MDB database...")
    proc = subprocess.Popen(
        ["mdb-export", "-0", "NULL", str(mdb_path), "HWSD2_LAYERS"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        if proc.stdout is None:
            return
        header_line = proc.stdout.readline()
        if not header_line:
            return
        headers = next(csv.reader(io.StringIO(header_line)))
        smu_col_idx = next(
            (i for i, h in enumerate(headers) if h.upper() == "HWSD2_SMU_ID"), 1
        )
        for row in csv.reader(proc.stdout):
            if not row:
                continue
            try:
                smu_id = int(row[smu_col_idx])
            except ValueError:
                continue
            MDB_LAYERS_CACHE.setdefault(smu_id, []).append(dict(zip(headers, row)))
    finally:
        if proc.poll() is None:
            proc.terminate()
        proc.wait()
    print(f"Preloaded {len(MDB_LAYERS_CACHE)} SMU layer maps from MDB.")


def verify_ocean_coordinate(
    client: TestClient, app_service: ApplicationService, lat: float, lon: float
) -> tuple[bool, str]:
    """Verify API and service behavior for an ocean coordinate."""
    coord = Coordinate(lat, lon)
    api_res = client.get("/v1/soil", params={"latitude": lat, "longitude": lon})
    if api_res.status_code != HTTP_204:
        return (
            False,
            f"Ocean coord ({lat}, {lon}) API expected 204, got {api_res.status_code}",
        )
    if app_service.get_soil_observation(coord) is not None:
        return (
            False,
            f"Ocean coord ({lat}, {lon}) AppService expected None, got observation",
        )
    return True, "Ocean ok"


def verify_land_coordinate(
    client: TestClient,
    repository: SQLiteSoilObservationRepository,
    app_service: ApplicationService,
    cursor: sqlite3.Cursor,
    smu_id: int,
    lat: float,
    lon: float,
) -> tuple[bool, str]:
    """Verify API, service, DB, and MDB correctness using a reused SQLite cursor."""
    coord = Coordinate(lat, lon)
    api_res = client.get("/v1/soil", params={"latitude": lat, "longitude": lon})
    if api_res.status_code != HTTP_200:
        return (
            False,
            f"Land coord ({lat}, {lon}) API expected 200, got {api_res.status_code}",
        )

    api_json = api_res.json()
    obs = app_service.get_soil_observation(coord)
    if obs is None:
        return (
            False,
            f"Land coord ({lat}, {lon}) AppService expected Observation, got None",
        )

    if (
        api_json["coordinate"]["latitude"] != obs.coordinate.latitude
        or api_json["coordinate"]["longitude"] != obs.coordinate.longitude
    ):
        return False, "API coordinate mismatch with ApplicationService"
    if len(api_json["profiles"]) != len(obs.profiles):
        return False, "API profiles count mismatch with ApplicationService"

    repo_obs = repository.get_by_key(smu_id, coord)
    if len(obs.profiles) != len(repo_obs.profiles):
        return False, "ApplicationService profiles count mismatch with Repository"

    sql_rows = cursor.execute(
        "SELECT SEQUENCE FROM HWSD2_LAYERS WHERE HWSD2_SMU_ID = ? ORDER BY SEQUENCE, TOPDEP",
        (smu_id,),
    ).fetchall()
    if not sql_rows:
        return False, f"SQLite returned 0 rows for SMU {smu_id}"

    sql_sequences = {r[0] for r in sql_rows}
    if len(sql_sequences) != len(repo_obs.profiles):
        return (
            False,
            f"SQLite sequences mismatch ({len(sql_sequences)} vs {len(repo_obs.profiles)})",
        )

    if MDB_LAYERS_CACHE:
        mdb_rows = MDB_LAYERS_CACHE.get(smu_id, [])
        if not mdb_rows or len(mdb_rows) != len(sql_rows):
            return (
                False,
                f"MDB rows count ({len(mdb_rows)}) mismatch with SQLite ({len(sql_rows)})",
            )

    return True, "Land ok"


def collect_coordinates(
    spatial_lookup: BILRasterSpatialLookupService,
) -> tuple[list[tuple[float, float, int]], list[tuple[float, float]]]:
    """Collect 1,000 land and 1,000 ocean coordinate samples."""
    land_coords: list[tuple[float, float, int]] = []
    ocean_coords: list[tuple[float, float]] = []
    rng = random.Random(42)

    while len(land_coords) < NUM_SAMPLES or len(ocean_coords) < NUM_SAMPLES:
        lat = rng.uniform(MIN_LAT, MAX_LAT)
        lon = rng.uniform(MIN_LON, MAX_LON)
        smu_id = spatial_lookup.resolve(Coordinate(lat, lon))
        if smu_id is not None:
            if len(land_coords) < NUM_SAMPLES:
                land_coords.append((lat, lon, smu_id))
        elif len(ocean_coords) < NUM_SAMPLES:
            ocean_coords.append((lat, lon))
    return land_coords, ocean_coords


def collect_coastline_pairs(
    spatial_lookup: BILRasterSpatialLookupService,
    land_coords: list[tuple[float, float, int]],
) -> list[tuple[tuple[float, float], tuple[float, float]]]:
    """Find adjacent land/ocean pixels forming coastline pairs."""
    pairs: list[tuple[tuple[float, float], tuple[float, float]]] = []
    deltas = ((PIXEL_SIZE, 0.0), (-PIXEL_SIZE, 0.0), (0.0, PIXEL_SIZE), (0.0, -PIXEL_SIZE))
    for lat, lon, _ in land_coords:
        if len(pairs) >= NUM_COASTLINE:
            break
        for dlat, dlon in deltas:
            adj_lat = lat + dlat
            adj_lon = lon + dlon
            if MIN_LAT <= adj_lat <= MAX_LAT and MIN_LON <= adj_lon <= MAX_LON:
                if spatial_lookup.resolve(Coordinate(adj_lat, adj_lon)) is None:
                    pairs.append(((lat, lon), (adj_lat, adj_lon)))
                    break
    return pairs


def main() -> None:
    print("=== STARTING CORRECTNESS AUDIT ===")
    raster_path = BIL_PATH if BIL_PATH.exists() else BILZ_PATH
    if not raster_path.exists() or not HDR_PATH.exists() or not DB_PATH.exists():
        print("Error: HWSD raster (.bil/.bilz), header, or database missing.")
        sys.exit(1)

    spatial_lookup = BILRasterSpatialLookupService(raster_path, HDR_PATH)
    repository = SQLiteSoilObservationRepository(DB_PATH)
    try:
        app_service = ApplicationService(spatial_lookup, repository)
        print("Collecting 1000 Land and 1000 Ocean coordinates...")
        land_coords, ocean_coords = collect_coordinates(spatial_lookup)
        print("Collecting 100 Coastline pairs...")
        coastline_pairs = collect_coastline_pairs(spatial_lookup, land_coords)
        preload_mdb_layers(MDB_PATH)

        environments = {
            "Glacier (Greenland)": (72.0, -40.0),
            "Urban (Rome)": (41.9028, 12.4964),
            "Water (Lake Victoria)": (-1.0, 33.0),
            "Desert (Sahara)": (25.0, 15.0),
            "Tropical Forest (Congo)": (-1.0, 20.0),
        }

        total_checks = 0
        passed_checks = 0
        with sqlite3.connect(str(DB_PATH)) as conn, TestClient(app) as client:
            cursor = conn.cursor()

            print("\nAuditing 1000 Land coordinates...")
            for idx, (lat, lon, smu_id) in enumerate(land_coords):
                ok, msg = verify_land_coordinate(
                    client, repository, app_service, cursor, smu_id, lat, lon
                )
                total_checks += 1
                if ok:
                    passed_checks += 1
                else:
                    print(f"Fail at land index {idx}: {msg}")

            print("Auditing 1000 Ocean coordinates...")
            for idx, (lat, lon) in enumerate(ocean_coords):
                ok, msg = verify_ocean_coordinate(client, app_service, lat, lon)
                total_checks += 1
                if ok:
                    passed_checks += 1
                else:
                    print(f"Fail at ocean index {idx}: {msg}")

            print("Auditing 100 Coastline pairs...")
            for idx, (land, ocean) in enumerate(coastline_pairs):
                land_smu = spatial_lookup.resolve(Coordinate(land[0], land[1]))
                if land_smu is None:
                    total_checks += 2
                    continue
                ok1, msg1 = verify_land_coordinate(
                    client, repository, app_service, cursor, land_smu, land[0], land[1]
                )
                ok2, msg2 = verify_ocean_coordinate(client, app_service, ocean[0], ocean[1])
                total_checks += 2
                if ok1 and ok2:
                    passed_checks += 2
                else:
                    print(f"Fail at coastline pair {idx}: {msg1} | {msg2}")

            print("Auditing specific environment coordinates...")
            for name, (lat, lon) in environments.items():
                smu_id = spatial_lookup.resolve(Coordinate(lat, lon))
                if smu_id is None:
                    ok, msg = verify_ocean_coordinate(client, app_service, lat, lon)
                else:
                    ok, msg = verify_land_coordinate(
                        client, repository, app_service, cursor, smu_id, lat, lon
                    )
                total_checks += 1
                if ok:
                    passed_checks += 1
                    print(f"  ✓ {name}: Passed")
                else:
                    print(f"  ✗ {name}: Failed ({msg})")

        print("\n=== CORRECTNESS AUDIT REPORT ===")
        print(f"Total Coordinates Verified: {total_checks}")
        print(f"Passed Checks:              {passed_checks}")
        print(
            f"Audit Result:               "
            f"{'SUCCESS' if passed_checks == total_checks else 'FAILED'}"
        )
    finally:
        spatial_lookup.close()
        repository.close()


if __name__ == "__main__":
    main()
