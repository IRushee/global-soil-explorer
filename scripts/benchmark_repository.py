"""Scale benchmarking script for the expanded SQLite repository."""

import random
import resource
import sqlite3
import statistics
import sys
import time
from pathlib import Path

from backend.repository.sqlite_repository import SQLiteSoilObservationRepository

DB_PATH = Path(__file__).resolve().parent.parent / "data" / "output" / "hwsd.db"


def get_memory_mb() -> float:
    """Return peak RSS in megabytes."""
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1024.0 * 1024.0)


def main() -> None:
    if not DB_PATH.exists():
        print(f"Error: Database missing at {DB_PATH}")
        sys.exit(1)

    with sqlite3.connect(str(DB_PATH)) as conn:
        # Query primary-key table instead of full-table DISTINCT on HWSD2_LAYERS
        smu_ids = [
            r[0]
            for r in conn.execute(
                "SELECT HWSD2_SMU_ID FROM HWSD2_SMU WHERE HWSD2_SMU_ID IS NOT NULL"
            ).fetchall()
        ]

    repo = SQLiteSoilObservationRepository(DB_PATH)
    perf = time.perf_counter
    rng = random.Random(42)
    try:
        # Warm connection pool and lookup caches before timing
        for smu_id in smu_ids[:10]:
            repo.get_by_key(smu_id)

        for count in (1, 100, 1000, 10000):
            queries = rng.choices(smu_ids, k=count)
            mem_start = get_memory_mb()
            t_start = perf()
            durations: list[float] = []
            for smu_id in queries:
                t0 = perf()
                repo.get_by_key(smu_id)
                durations.append((perf() - t0) * 1000.0)
            total_time_ms = (perf() - t_start) * 1000.0
            mem_end = get_memory_mb()

            durations.sort()
            print(f"Benchmark: {count:,} queries")
            print(f"  - Total Time: {total_time_ms:.2f} ms")
            print(f"  - Average: {total_time_ms / count:.3f} ms/query")
            print(f"  - Median: {statistics.median(durations):.3f} ms")
            print(f"  - P95: {durations[min(count - 1, int(count * 0.95))]:.3f} ms")
            print(f"  - P99: {durations[min(count - 1, int(count * 0.99))]:.3f} ms")
            print(f"  - Memory growth: {mem_end - mem_start:.2f} MB")
    finally:
        repo.close()


if __name__ == "__main__":
    main()
