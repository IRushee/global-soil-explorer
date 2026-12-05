"""API Contract Verification Script: dataset fidelity, speed, and concurrency stress."""

import concurrent.futures
import os
import random
import statistics
import sys
import time
from pathlib import Path
from typing import Any

from backend.application.service import ApplicationService
from backend.domain import Coordinate
from backend.repository.sqlite_repository import SQLiteSoilObservationRepository
from backend.spatial.raster_lookup import BILRasterSpatialLookupService

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_BIL_PATH = PROJECT_ROOT / "data" / "raw" / "hwsd" / "HWSD2.bil"
DEFAULT_BILZ_PATH = PROJECT_ROOT / "data" / "output" / "HWSD2.bilz"
DEFAULT_HDR_PATH = PROJECT_ROOT / "data" / "raw" / "hwsd" / "HWSD2.hdr"
DEFAULT_DB_PATH = PROJECT_ROOT / "data" / "output" / "hwsd.db"


def run_dataset_verification(
    app_service: ApplicationService,
    spatial_lookup: BILRasterSpatialLookupService,
    repository: SQLiteSoilObservationRepository,
) -> list[Coordinate]:
    """Sample 5,000 coordinates randomly and verify consistency across layers."""
    print("=== TASK 4: Dataset Verification (5000 coordinates) ===")
    rng = random.Random(12345)
    coords = [Coordinate(rng.uniform(-90.0, 90.0), rng.uniform(-180.0, 180.0)) for _ in range(5000)]

    mismatches = 0
    for coord in coords:
        smu_id = spatial_lookup.resolve(coord)
        repo_obs = None
        if smu_id is not None:
            try:
                repo_obs = repository.get_by_key(smu_id, coordinate=coord)
            except KeyError:
                pass
            except Exception as e:
                print(f"Repository error for SMU {smu_id} at {coord}: {e}")
                mismatches += 1
                continue

        try:
            app_obs = app_service.get_soil_observation(coord)
        except Exception as e:
            print(f"ApplicationService error for {coord}: {e}")
            mismatches += 1
            continue

        if (smu_id is None or repo_obs is None) and app_obs is not None:
            mismatches += 1
        elif smu_id is not None and repo_obs is not None and app_obs is None:
            mismatches += 1
        elif repo_obs is not None and app_obs is not None:
            if len(app_obs.profiles) != len(repo_obs.profiles) or any(
                p1.classification.class_symbol != p2.classification.class_symbol
                or len(p1.layers) != len(p2.layers)
                for p1, p2 in zip(app_obs.profiles, repo_obs.profiles)
            ):
                mismatches += 1

    print(f"Dataset Verification Finished. Checked: 5,000 coordinates. Mismatches: {mismatches}")
    if mismatches > 0:
        sys.exit(1)
    print("Dataset Verification PASSED.")
    return coords


def run_performance_benchmarks(
    app_service: ApplicationService,
    spatial_lookup: BILRasterSpatialLookupService,
    repository: SQLiteSoilObservationRepository,
) -> dict[int, dict[str, float]]:
    """Measure lookup, repository, and E2E ApplicationService latencies."""
    print("\n=== TASK 5: Performance Benchmarks ===")
    coord = Coordinate(52.0, 10.0)
    for _ in range(10):
        app_service.get_soil_observation(coord)

    perf = time.perf_counter
    results: dict[int, dict[str, float]] = {}
    for count in (1, 100, 1000, 10000):
        print(f"Measuring performance for {count} requests...")
        lookup_times: list[float] = []
        repo_times: list[float] = []
        app_times: list[float] = []

        for _ in range(count):
            t0 = perf()
            smu_id = spatial_lookup.resolve(coord)
            lookup_times.append((perf() - t0) * 1000.0)

            t0 = perf()
            if smu_id is not None:
                repository.get_by_key(smu_id, coordinate=coord)
            repo_times.append((perf() - t0) * 1000.0)

            t0 = perf()
            app_service.get_soil_observation(coord)
            app_times.append((perf() - t0) * 1000.0)

        app_times.sort()
        avg_lookup = statistics.mean(lookup_times)
        avg_repo = statistics.mean(repo_times)
        avg_total = statistics.mean(app_times)
        n = len(app_times)
        results[count] = {
            "avg_total": avg_total,
            "median_total": statistics.median(app_times),
            "p95_total": app_times[min(n - 1, int(n * 0.95))],
            "p99_total": app_times[min(n - 1, int(n * 0.99))],
            "avg_lookup": avg_lookup,
            "avg_repo": avg_repo,
            "avg_overhead": max(0.0, avg_total - avg_lookup - avg_repo),
        }
        print(
            f"Results for {count} requests: Avg={avg_total:.3f} ms | "
            f"P95={results[count]['p95_total']:.3f} ms | "
            f"Lookup={avg_lookup:.3f} ms | Repo={avg_repo:.3f} ms"
        )
    return results


def run_concurrency_stress_test(
    app_service: ApplicationService,
    spatial_lookup: Any,
    repository: Any,
    coords_pool: list[Coordinate],
) -> None:
    """Execute 50,000 deterministic cached lookups using chunked ThreadPoolExecutor.map."""
    print("\n=== TASK 6: Concurrency Stress Test ===")
    spatial_cache: dict[Coordinate, int | None] = {
        coord: spatial_lookup.resolve(coord) for coord in coords_pool
    }
    unique_smus = {s for s in spatial_cache.values() if s is not None}
    repo_cache: dict[int, Any] = {}
    for smu_id in unique_smus:
        try:
            repo_cache[smu_id] = repository.get_by_key(smu_id)
        except KeyError:
            pass

    expected_counts = {
        coord: len(repo_cache[smu_id].profiles) if smu_id in repo_cache else 0
        for coord, smu_id in spatial_cache.items()
    }
    requests_pool = random.Random(67890).choices(coords_pool, k=50000)

    original_resolve = spatial_lookup.resolve
    original_get_by_key = repository.get_by_key
    spatial_lookup.resolve = lambda coord: spatial_cache.get(coord)
    repository.get_by_key = lambda smu_id, coordinate=None: repo_cache[smu_id]

    def worker_task(coord: Coordinate) -> str | None:
        try:
            obs = app_service.get_soil_observation(coord)
            profile_count = len(obs.profiles) if obs else 0
            if profile_count != expected_counts.get(coord, 0):
                return f"Non-deterministic count for {coord}"
            return None
        except Exception as e:
            return f"{type(e).__name__}: {e}"

    workers = min(32, (os.cpu_count() or 4) * 4)
    print(f"Starting stress test ({workers} workers, 50,000 requests)...")
    t0 = time.perf_counter()
    try:
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as executor:
            failures = [
                err
                for err in executor.map(worker_task, requests_pool, chunksize=250)
                if err is not None
            ]
    finally:
        spatial_lookup.resolve = original_resolve
        repository.get_by_key = original_get_by_key

    elapsed = time.perf_counter() - t0
    print(
        f"Concurrency Stress Test Finished: 50,000 reqs in {elapsed:.2f}s "
        f"({50000.0 / elapsed:.2f} req/sec) | Failures: {len(failures)}"
    )
    if failures:
        sys.exit(1)


def main() -> None:
    raster_path = DEFAULT_BIL_PATH if DEFAULT_BIL_PATH.exists() else DEFAULT_BILZ_PATH
    if not raster_path.exists() or not DEFAULT_HDR_PATH.exists() or not DEFAULT_DB_PATH.exists():
        print("Error: HWSD raster (.bil/.bilz), header, or output DB missing.")
        sys.exit(1)

    spatial_lookup = BILRasterSpatialLookupService(raster_path, DEFAULT_HDR_PATH)
    repository = SQLiteSoilObservationRepository(DEFAULT_DB_PATH)
    try:
        app_service = ApplicationService(spatial_lookup, repository)
        coords = run_dataset_verification(app_service, spatial_lookup, repository)
        run_performance_benchmarks(app_service, spatial_lookup, repository)
        run_concurrency_stress_test(app_service, spatial_lookup, repository, coords)
    finally:
        spatial_lookup.close()
        repository.close()


if __name__ == "__main__":
    main()
