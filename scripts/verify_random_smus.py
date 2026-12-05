"""Verification script reconstructing domain models for 1,000 sampled SMUs in batches."""

import random
import sqlite3
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any

from backend.domain import (
    ChemicalProperties,
    EnvironmentalContext,
    HydraulicProperties,
    HydrologicContext,
    LandLimitations,
    LayerMeasurements,
    PhysicalProperties,
    SoilTexture,
)

DB_PATH = Path(__file__).resolve().parent.parent / "data" / "output" / "hwsd.db"
BATCH_SIZE = 500


def _clean_str(val: Any) -> Any:
    return None if val in (None, -9, "-9", "") else val


def _clean_num(val: Any) -> Any:
    return None if val is not None and val < 0 else val


def main() -> None:
    if not DB_PATH.exists():
        print(f"Error: Database missing at {DB_PATH}")
        sys.exit(1)

    with sqlite3.connect(str(DB_PATH)) as conn:
        cursor = conn.cursor()
        smu_ids = [
            r[0]
            for r in cursor.execute(
                "SELECT HWSD2_SMU_ID FROM HWSD2_SMU WHERE HWSD2_SMU_ID IS NOT NULL"
            ).fetchall()
        ]
        random.seed(42)
        sample_smus = random.sample(smu_ids, min(1000, len(smu_ids)))
        print(f"Sampling {len(sample_smus)} SMUs for end-to-end domain model validation...")

        cols = [r[1] for r in cursor.execute("PRAGMA table_info(HWSD2_LAYERS)").fetchall()]
        col_idx = {name: i for i, name in enumerate(cols)}

        koppen_by_smu: dict[int, Any] = {}
        layers_by_smu: dict[int, dict[Any, list[tuple[Any, ...]]]] = defaultdict(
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
                layers_by_smu[row[col_idx["HWSD2_SMU_ID"]]][row[col_idx["SEQUENCE"]]].append(row)

    success_count = 0
    for smu_id in sample_smus:
        try:
            EnvironmentalContext(koppen_climate=koppen_by_smu.get(smu_id))
            for l_rows in layers_by_smu[smu_id].values():
                first = l_rows[0]
                HydrologicContext(
                    drainage=_clean_str(first[col_idx["DRAINAGE"]]),
                    water_regime=_clean_str(first[col_idx["SWR"]]),
                    impermeable_layer=_clean_str(first[col_idx["IL"]]),
                )
                LandLimitations(
                    root_depth=_clean_str(first[col_idx["ROOT_DEPTH"]]),
                    root_obstacles=_clean_str(first[col_idx["ROOTS"]]),
                    phase1=_clean_str(first[col_idx["PHASE1"]]),
                    phase2=_clean_str(first[col_idx["PHASE2"]]),
                    additional_property=_clean_str(first[col_idx["ADD_PROP"]]),
                )
                for row in l_rows:
                    texture = SoilTexture(
                        usda_texture=_clean_str(row[col_idx["TEXTURE_USDA"]]),
                        soter_texture=_clean_str(row[col_idx["TEXTURE_SOTER"]]),
                    )
                    phys = PhysicalProperties(
                        sand=_clean_num(row[col_idx["SAND"]]),
                        silt=_clean_num(row[col_idx["SILT"]]),
                        clay=_clean_num(row[col_idx["CLAY"]]),
                        coarse_fragments=_clean_num(row[col_idx["COARSE"]]),
                        bulk_density=_clean_num(row[col_idx["BULK"]]),
                        ref_bulk_density=_clean_num(row[col_idx["REF_BULK"]]),
                    )
                    chem = ChemicalProperties(
                        ph=_clean_num(row[col_idx["PH_WATER"]]),
                        organic_carbon=_clean_num(row[col_idx["ORG_CARBON"]]),
                        total_nitrogen=_clean_num(row[col_idx["TOTAL_N"]]),
                        cn_ratio=_clean_num(row[col_idx["CN_RATIO"]]),
                        cec_soil=_clean_num(row[col_idx["CEC_SOIL"]]),
                        cec_clay=_clean_num(row[col_idx["CEC_CLAY"]]),
                        effective_cec=_clean_num(row[col_idx["CEC_EFF"]]),
                        teb=_clean_num(row[col_idx["TEB"]]),
                        base_saturation=_clean_num(row[col_idx["BSAT"]]),
                        aluminum_saturation=_clean_num(row[col_idx["ALUM_SAT"]]),
                        esp=_clean_num(row[col_idx["ESP"]]),
                        calcium_carbonate=_clean_num(row[col_idx["TCARBON_EQ"]]),
                        gypsum=_clean_num(row[col_idx["GYPSUM"]]),
                        electrical_conductivity=_clean_num(row[col_idx["ELEC_COND"]]),
                    )
                    hyd = HydraulicProperties(
                        available_water_capacity=_clean_num(row[col_idx["AWC"]])
                    )
                    LayerMeasurements(physical=phys, chemical=chem, hydraulic=hyd)
                    _ = texture
            success_count += 1
        except Exception as e:
            print(f"Failed at SMU {smu_id}: {e}")
            sys.exit(1)

    print(
        f"Verification completed. Successfully constructed domain objects "
        f"for {success_count}/{len(sample_smus)} sampled SMUs with ZERO errors."
    )


if __name__ == "__main__":
    main()
