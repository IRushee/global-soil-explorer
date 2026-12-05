"""Performance benchmarking script for the FastAPI REST API layer."""

import logging
import statistics
import time
from typing import Any

from backend.api.app import app
from backend.domain import Coordinate
from fastapi.testclient import TestClient

logging.getLogger("httpx").setLevel(logging.WARNING)

LATITUDE = 52.0
LONGITUDE = 10.0


def _pct(sorted_vals: list[float], fraction: float) -> float:
    return sorted_vals[min(len(sorted_vals) - 1, int(len(sorted_vals) * fraction))]


def run_benchmark(num_requests: int) -> dict[str, Any]:
    """Benchmark E2E API, ApplicationService, spatial lookup, and repository."""
    print(f"Running benchmark with {num_requests} requests...")

    api_latencies: list[float] = []
    app_service_latencies: list[float] = []
    lookup_latencies: list[float] = []
    repo_latencies: list[float] = []
    coord = Coordinate(LATITUDE, LONGITUDE)
    params = {"latitude": LATITUDE, "longitude": LONGITUDE}

    with TestClient(app) as client:
        spatial_lookup = app.state.spatial_lookup
        repository = app.state.repository
        app_service = app.state.application_service

        for _ in range(10):
            client.get("/v1/soil", params=params)

        perf = time.perf_counter
        for _ in range(num_requests):
            t0 = perf()
            resp = client.get("/v1/soil", params=params)
            api_latencies.append((perf() - t0) * 1000.0)
            if resp.status_code != 200:
                raise RuntimeError(f"Unexpected status {resp.status_code}: {resp.text}")

            t0 = perf()
            app_service.get_soil_observation(coord)
            app_service_latencies.append((perf() - t0) * 1000.0)

            t0 = perf()
            smu_id = spatial_lookup.resolve(coord)
            lookup_latencies.append((perf() - t0) * 1000.0)

            if smu_id is not None:
                t0 = perf()
                repository.get_by_key(smu_id)
                repo_latencies.append((perf() - t0) * 1000.0)

    api_latencies.sort()
    avg_api = statistics.mean(api_latencies)
    avg_app = statistics.mean(app_service_latencies)
    return {
        "count": num_requests,
        "api": {
            "mean": avg_api,
            "median": statistics.median(api_latencies),
            "min": api_latencies[0],
            "max": api_latencies[-1],
            "p95": _pct(api_latencies, 0.95),
        },
        "app_service": avg_app,
        "spatial_lookup": statistics.mean(lookup_latencies),
        "repository": statistics.mean(repo_latencies) if repo_latencies else 0.0,
        "fastapi_overhead": max(0.0, avg_api - avg_app),
    }


def format_results(res: dict[str, Any]) -> None:
    """Print formatted benchmark summary."""
    print(f"\n=== RESULTS FOR {res['count']} REQUESTS ===")
    print(
        f"API E2E Latency:      "
        f"Avg: {res['api']['mean']:.3f} ms | "
        f"Median: {res['api']['median']:.3f} ms | "
        f"Min: {res['api']['min']:.3f} ms | "
        f"Max: {res['api']['max']:.3f} ms | "
        f"95th: {res['api']['p95']:.3f} ms"
    )
    print("Breakdown:")
    print(f"  - FastAPI Overhead:   {res['fastapi_overhead']:.3f} ms")
    print(f"  - ApplicationService: {res['app_service']:.3f} ms")
    print(f"    - Spatial Lookup:   {res['spatial_lookup']:.3f} ms")
    print(f"    - Repository DB:    {res['repository']:.3f} ms")


if __name__ == "__main__":
    format_results(run_benchmark(100))
    format_results(run_benchmark(1000))
