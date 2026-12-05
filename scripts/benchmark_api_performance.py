"""API Performance Benchmark measuring E2E, AppService, and Schema Serialization."""

import logging
import statistics
import time

from backend.api.app import app
from backend.api.routers.soil import _build_soil_schema
from backend.domain import Coordinate
from fastapi.testclient import TestClient

logging.getLogger("httpx").setLevel(logging.WARNING)

LATITUDE = 52.0
LONGITUDE = 10.0


def main() -> None:
    print("=== STARTING API PERFORMANCE BENCHMARK ===")
    coord = Coordinate(LATITUDE, LONGITUDE)
    params = {"latitude": LATITUDE, "longitude": LONGITUDE}
    perf = time.perf_counter

    with TestClient(app) as client:
        repository = app.state.repository
        app_service = app.state.application_service

        for _ in range(10):
            client.get("/v1/soil", params=params)

        for count in (1, 100, 1000, 10000):
            print(f"\nBenchmarking {count} requests...")
            api_times: list[float] = []
            app_times: list[float] = []
            serialization_times: list[float] = []

            for _ in range(count):
                t0 = perf()
                resp = client.get("/v1/soil", params=params)
                api_times.append((perf() - t0) * 1000.0)
                if resp.status_code != 200:
                    raise RuntimeError(f"Unexpected status {resp.status_code}")

                t0 = perf()
                obs = app_service.get_soil_observation(coord)
                app_times.append((perf() - t0) * 1000.0)

                t0 = perf()
                if obs is not None:
                    _build_soil_schema(obs, repository).model_dump_json()
                serialization_times.append((perf() - t0) * 1000.0)

            api_times.sort()
            avg_api = statistics.mean(api_times)
            avg_app = statistics.mean(app_times)
            avg_ser = statistics.mean(serialization_times)
            avg_overhead = max(0.0, avg_api - avg_app - avg_ser)
            n = len(api_times)

            print(f"Results for {count} requests:")
            print(f"  Total API Latency (Avg):    {avg_api:.3f} ms")
            print(f"  Total API Latency (Median): {statistics.median(api_times):.3f} ms")
            print(f"  Total API Latency (P95):    {api_times[min(n - 1, int(n * 0.95))]:.3f} ms")
            print(f"  Total API Latency (P99):    {api_times[min(n - 1, int(n * 0.99))]:.3f} ms")
            print("  Breakdown:")
            print(f"    - Application Service:            {avg_app:.3f} ms")
            print(f"    - Serialization (Pydantic+JSON):  {avg_ser:.3f} ms")
            print(f"    - FastAPI / TestClient Overhead:  {avg_overhead:.3f} ms")


if __name__ == "__main__":
    main()
