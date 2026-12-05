"""API response serialization benchmark using production schema mapper."""

import sys
import time
from pathlib import Path

from backend.api.routers.soil import _build_soil_schema
from backend.application.service import ApplicationService
from backend.domain import Coordinate
from backend.repository.sqlite_repository import SQLiteSoilObservationRepository
from backend.spatial.raster_lookup import BILRasterSpatialLookupService

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_BIL_PATH = PROJECT_ROOT / "data" / "raw" / "hwsd" / "HWSD2.bil"
DEFAULT_BILZ_PATH = PROJECT_ROOT / "data" / "output" / "HWSD2.bilz"
DEFAULT_HDR_PATH = PROJECT_ROOT / "data" / "raw" / "hwsd" / "HWSD2.hdr"
DEFAULT_DB_PATH = PROJECT_ROOT / "data" / "output" / "hwsd.db"


def _resolve_raster() -> Path:
    return DEFAULT_BIL_PATH if DEFAULT_BIL_PATH.exists() else DEFAULT_BILZ_PATH


def main() -> None:
    print("=== STARTING SERIALIZATION AND API PERFORMANCE AUDIT ===")

    raster_path = _resolve_raster()
    if not raster_path.exists() or not DEFAULT_HDR_PATH.exists() or not DEFAULT_DB_PATH.exists():
        print("Error: HWSD raster (.bil/.bilz), header, or SQLite DB missing.")
        sys.exit(1)

    spatial_lookup = BILRasterSpatialLookupService(raster_path, DEFAULT_HDR_PATH)
    repository = SQLiteSoilObservationRepository(DEFAULT_DB_PATH)
    try:
        app_service = ApplicationService(spatial_lookup, repository)
        coord = Coordinate(52.0, 10.0)
        obs = app_service.get_soil_observation(coord)
        if obs is None:
            print("Error: Could not retrieve soil observation for coordinate.")
            sys.exit(1)

        print(f"Observation retrieved: Coordinate ({coord.latitude}, {coord.longitude})")
        print(f"Number of Profiles: {len(obs.profiles)}")
        for i, profile in enumerate(obs.profiles):
            print(
                f"  - Profile {i + 1} Class: {profile.classification.class_name} "
                f"({profile.classification.class_symbol})"
            )
            print(f"  - Profile {i + 1} Layers Count: {len(profile.layers)}")

        print("\nMeasuring serialization latency...")
        # Warm up JIT/Pydantic internals once before timing
        json_data = _build_soil_schema(obs, repository).model_dump_json()

        t_start = time.perf_counter()
        for _ in range(10000):
            json_data = _build_soil_schema(obs, repository).model_dump_json()
        total_time_ms = (time.perf_counter() - t_start) * 1000.0

        print("Serialization Benchmark (10,000 iterations):")
        print(f"  - Total Time: {total_time_ms:.2f} ms")
        print(f"  - Avg serialization time: {total_time_ms / 10000.0:.3f} ms per observation")
        json_bytes = len(json_data.encode("utf-8"))
        print(
            f"  - Response JSON payload size: {json_bytes} bytes ({json_bytes / 1024.0:.3f} KB)"
        )
    finally:
        spatial_lookup.close()
        repository.close()


if __name__ == "__main__":
    main()
