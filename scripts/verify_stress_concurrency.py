"""Stress concurrency and database correctness verification script."""

import concurrent.futures
import os
import random
import resource
import sqlite3
import sys
import time
from collections import defaultdict
from pathlib import Path
from typing import Any

from backend.domain import Coordinate
from backend.repository.sqlite_repository import SQLiteSoilObservationRepository

DB_PATH = Path(__file__).resolve().parent.parent / "data" / "output" / "hwsd.db"
BATCH_SIZE = 500


def get_memory_mb() -> float:
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1024.0 * 1024.0)


def _clean_val(v: Any) -> Any:
    if v in (None, "", -9, -9.0, "-9", "-9.0"):
        return None
    if isinstance(v, (float, int)) and v < 0:
        return None
    if isinstance(v, str):
        s = v.strip()
        return None if s in ("", "-9", "-") else s
    return v


def run_correctness_audit(
    repo: SQLiteSoilObservationRepository,
    cursor: sqlite3.Cursor,
    smu_ids: list[int],
) -> None:
    """Batch-load 5,000 SMUs and verify repository mapping accuracy."""
    print("Step 1: Running correctness audit over 5,000 random SMU samples...")
    sample_smus = random.sample(smu_ids, min(5000, len(smu_ids)))

    cursor.execute("SELECT * FROM HWSD2_LAYERS LIMIT 1")
    col_names = [col[0].lower() for col in cursor.description]

    koppen_by_smu: dict[int, Any] = {}
    layers_by_smu: dict[int, dict[Any, list[dict[str, Any]]]] = defaultdict(
        lambda: defaultdict(list)
    )
    for offset in range(0, len(sample_smus), BATCH_SIZE):
        chunk = sample_smus[offset : offset + BATCH_SIZE]
        placeholders = ",".join("?" * len(chunk))
        for smu_id, koppen in cursor.execute(
            f"SELECT HWSD2_SMU_ID, KOPPEN FROM HWSD2_SMU WHERE HWSD2_SMU_ID IN ({placeholders})",
            chunk,
        ):
            koppen_by_smu[smu_id] = koppen
        for row in cursor.execute(
            f"SELECT * FROM HWSD2_LAYERS WHERE HWSD2_SMU_ID IN ({placeholders}) "
            "ORDER BY HWSD2_SMU_ID, SEQUENCE, TOPDEP",
            chunk,
        ):
            rl = dict(zip(col_names, row))
            layers_by_smu[rl["hwsd2_smu_id"]][rl["sequence"]].append(rl)

    coord = Coordinate(12.34, 56.78)
    mismatches = 0
    for smu_id in sample_smus:
        try:
            obs = repo.get_by_key(smu_id, coordinate=coord)
        except Exception as e:
            print(f"Constructor failure at SMU {smu_id}: {e}")
            mismatches += 1
            continue

        raw_koppen = koppen_by_smu.get(smu_id)
        if raw_koppen is not None and str(raw_koppen).strip() != "":
            if (
                not obs.environmental_context
                or obs.environmental_context.koppen_climate
                != str(raw_koppen).strip().upper()
            ):
                mismatches += 1
                continue

        seq_groups = layers_by_smu[smu_id]
        if len(obs.profiles) != len(seq_groups):
            mismatches += 1
            continue

        for profile in obs.profiles:
            matched_group = seq_groups.get(profile.sequence_index)
            if not matched_group:
                mismatches += 1
                break
            layer = profile.layers[0]
            raw_lay = matched_group[0]
            if (
                layer.measurements.physical.sand != _clean_val(raw_lay.get("sand"))
                or layer.measurements.chemical.ph != _clean_val(raw_lay.get("ph_water"))
                or layer.measurements.hydraulic.available_water_capacity
                != _clean_val(raw_lay.get("awc"))
            ):
                mismatches += 1
                break

    print(
        f"Correctness Audit Finished: {len(sample_smus)} SMUs checked. "
        f"Mismatch count = {mismatches} (Expected: 0)."
    )
    if mismatches > 0:
        sys.exit(1)


def _query_profile_count(repo_and_smu: tuple[SQLiteSoilObservationRepository, int]) -> int:
    repo, smu_id = repo_and_smu
    return len(repo.get_by_key(smu_id).profiles)


def run_stress_concurrency(
    repo: SQLiteSoilObservationRepository, smu_ids: list[int]
) -> None:
    """Execute 50,000 concurrent queries sized to avoid OS thread lock thrashing."""
    workers = min(32, (os.cpu_count() or 4) * 4)
    print(f"Step 2: Starting stress concurrency test ({workers} workers, 50,000 queries)...")
    queries = random.choices(smu_ids, k=50000)

    def task(smu_id: int) -> int:
        return len(repo.get_by_key(smu_id).profiles)

    t0 = time.perf_counter()
    mem_start = get_memory_mb()

    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as executor:
        results = list(executor.map(task, queries, chunksize=250))

    elapsed = time.perf_counter() - t0
    mem_end = get_memory_mb()

    print("Stress Concurrency Finished:")
    print(f"  - Total Queries executed: {len(results):,}")
    print(f"  - Total Duration: {elapsed * 1000.0:.2f} ms")
    print(f"  - Throughput: {len(queries) / elapsed:.2f} queries/sec")
    print(f"  - Peak RSS Memory growth: {mem_end - mem_start:.2f} MB")


def main() -> None:
    if not DB_PATH.exists():
        print(f"Error: DB not found at {DB_PATH}")
        sys.exit(1)

    repo = SQLiteSoilObservationRepository(DB_PATH)
    try:
        with sqlite3.connect(str(DB_PATH)) as conn:
            cursor = conn.cursor()
            smu_ids = [
                r[0]
                for r in cursor.execute(
                    "SELECT HWSD2_SMU_ID FROM HWSD2_SMU WHERE HWSD2_SMU_ID IS NOT NULL"
                ).fetchall()
            ]
            run_correctness_audit(repo, cursor, smu_ids)
        run_stress_concurrency(repo, smu_ids)
    finally:
        repo.close()


if __name__ == "__main__":
    main()
