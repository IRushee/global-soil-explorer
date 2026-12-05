"""Scale benchmarking script for domain value objects."""

import gc
import resource
import time

from backend.domain import (
    ChemicalProperties,
    DatasetMetadata,
    EnvironmentalContext,
    HydraulicProperties,
    HydrologicContext,
    LandLimitations,
    LayerMeasurements,
    PhysicalProperties,
)


def get_memory_usage_mb() -> float:
    """Return peak resident set size in megabytes."""
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1024.0 * 1024.0)


def benchmark(n: int) -> None:
    """Measure creation latency and retained memory for `n` domain bundles."""
    gc.collect()
    mem_start = get_memory_usage_mb()
    t0 = time.perf_counter()

    objects = [
        (
            phys := PhysicalProperties(sand=40.0, silt=30.0, clay=30.0, bulk_density=1.4),
            chem := ChemicalProperties(ph=6.5, organic_carbon=2.5),
            hyd := HydraulicProperties(available_water_capacity=150.0),
            LayerMeasurements(physical=phys, chemical=chem, hydraulic=hyd),
            EnvironmentalContext(koppen_climate="A"),
            HydrologicContext(drainage="MW"),
            LandLimitations(root_depth=1),
            DatasetMetadata(coverage=1, library="HWSD"),
        )
        for _ in range(n)
    ]

    total_time_ms = (time.perf_counter() - t0) * 1000.0
    mem_diff_mb = get_memory_usage_mb() - mem_start
    del objects

    print(f"Scale: {n:,} instances")
    print(f"  - Total Time: {total_time_ms:.2f} ms")
    print(f"  - Avg creation time: {(total_time_ms * 1000.0) / n:.3f} microseconds")
    print(f"  - Memory growth: {mem_diff_mb:.2f} MB")


if __name__ == "__main__":
    for count in (10000, 100000, 1000000):
        benchmark(count)
