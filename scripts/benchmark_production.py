"""Production throughput and latency benchmark for the FastAPI REST API."""

import logging
import resource
import statistics
import time
from typing import Any

from backend.api.app import app
from fastapi.testclient import TestClient

logging.getLogger("httpx").setLevel(logging.WARNING)

LATITUDE = 52.0
LONGITUDE = 10.0


def get_memory_usage_mb() -> float:
    """Return peak resident set size in megabytes."""
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1024.0 * 1024.0)


def run_benchmark(client: TestClient, num_requests: int) -> dict[str, Any]:
    """Run `num_requests` against an already-initialized FastAPI TestClient."""
    print(f"Benchmarking {num_requests} requests...")
    params = {"latitude": LATITUDE, "longitude": LONGITUDE}
    latencies: list[float] = []
    perf = time.perf_counter

    mem_start = get_memory_usage_mb()
    start_time = perf()
    for _ in range(num_requests):
        t0 = perf()
        resp = client.get("/v1/soil", params=params)
        latencies.append((perf() - t0) * 1000.0)
        if resp.status_code != 200:
            raise RuntimeError(f"Unexpected status {resp.status_code}")
    end_time = perf()
    mem_end = get_memory_usage_mb()

    latencies.sort()
    elapsed = end_time - start_time
    n = len(latencies)
    return {
        "count": num_requests,
        "avg": statistics.mean(latencies),
        "median": statistics.median(latencies),
        "p95": latencies[min(n - 1, int(n * 0.95))],
        "p99": latencies[min(n - 1, int(n * 0.99))],
        "throughput": num_requests / elapsed if elapsed > 0 else 0.0,
        "memory_start_mb": mem_start,
        "memory_end_mb": mem_end,
        "memory_diff_mb": mem_end - mem_start,
    }


def print_report(res: dict[str, Any]) -> None:
    """Print formatted benchmark results."""
    print(f"\n=== BENCHMARK FOR {res['count']} REQUESTS ===")
    print(f"Throughput:  {res['throughput']:.2f} req/sec")
    print("Latency:")
    print(f"  - Average: {res['avg']:.3f} ms")
    print(f"  - Median:  {res['median']:.3f} ms")
    print(f"  - P95:     {res['p95']:.3f} ms")
    print(f"  - P99:     {res['p99']:.3f} ms")
    print("Memory:")
    print(f"  - Start:   {res['memory_start_mb']:.2f} MB")
    print(f"  - End:     {res['memory_end_mb']:.2f} MB")
    print(f"  - Growth:  {res['memory_diff_mb']:.2f} MB")


def main() -> None:
    with TestClient(app) as client:
        for _ in range(10):
            client.get("/v1/soil", params={"latitude": LATITUDE, "longitude": LONGITUDE})
        for count in (1, 100, 1000, 5000):
            print_report(run_benchmark(client, count))


if __name__ == "__main__":
    main()
