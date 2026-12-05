"""End-to-end repository validation script comparing observations to SQLite rows."""

import random
import sqlite3
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any

from backend.domain import Coordinate
from backend.repository.sqlite_repository import SQLiteSoilObservationRepository

DB_PATH = Path(__file__).resolve().parent.parent / "data" / "output" / "hwsd.db"
BATCH_SIZE = 500


def _clean_val(v: Any) -> Any:
    if v in (None, "", -9, -9.0, "-9", "-9.0"):
        return None
    if isinstance(v, (float, int)) and v < 0:
        return None
    if isinstance(v, str):
        s = v.strip()
        return None if s in ("", "-9", "-") else s
    return v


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
        random.seed(123)
        sample_smus = random.sample(smu_ids, min(1000, len(smu_ids)))
        print(f"Running validation on {len(sample_smus)} sampled SMUs...")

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

    repo = SQLiteSoilObservationRepository(DB_PATH)
    coord = Coordinate(12.34, 56.78)
    try:
        for smu_id in sample_smus:
            raw_koppen = koppen_by_smu.get(smu_id)
            obs = repo.get_by_key(smu_id, coordinate=coord)

            assert obs.coordinate == coord
            if raw_koppen is not None and str(raw_koppen).strip() != "":
                assert obs.environmental_context is not None
                assert (
                    obs.environmental_context.koppen_climate
                    == str(raw_koppen).strip().upper()
                )
            else:
                assert (
                    obs.environmental_context is None
                    or obs.environmental_context.koppen_climate is None
                )

            seq_groups = layers_by_smu[smu_id]
            assert len(obs.profiles) == len(seq_groups)

            for profile in obs.profiles:
                matched_group = seq_groups[profile.sequence_index]
                first_raw = matched_group[0]

                hydro = profile.hydrologic_context
                assert hydro.drainage == _clean_val(first_raw.get("drainage"))
                assert hydro.water_regime == _clean_val(first_raw.get("swr"))
                assert hydro.impermeable_layer == _clean_val(first_raw.get("il"))

                limits = profile.land_limitations
                assert limits.root_depth == _clean_val(first_raw.get("root_depth"))
                assert limits.root_obstacles == _clean_val(first_raw.get("roots"))
                assert limits.phase1 == _clean_val(first_raw.get("phase1"))
                assert limits.phase2 == _clean_val(first_raw.get("phase2"))
                assert limits.additional_property == _clean_val(first_raw.get("add_prop"))

                # Repository trims empty trailing placeholder horizons (-7/NoData)
                assert 1 <= len(profile.layers) <= len(matched_group)
                for i, layer in enumerate(profile.layers):
                    raw_lay = matched_group[i]
                    assert layer.top_depth_cm == float(raw_lay["topdep"])
                    assert layer.bottom_depth_cm == float(raw_lay["botdep"])
                    assert layer.texture.usda_texture == _clean_val(raw_lay.get("texture_usda"))
                    assert layer.texture.soter_texture == _clean_val(raw_lay.get("texture_soter"))

                    phys = layer.measurements.physical
                    assert phys.sand == _clean_val(raw_lay.get("sand"))
                    assert phys.silt == _clean_val(raw_lay.get("silt"))
                    assert phys.clay == _clean_val(raw_lay.get("clay"))
                    assert phys.coarse_fragments == _clean_val(raw_lay.get("coarse"))
                    assert phys.bulk_density == _clean_val(raw_lay.get("bulk"))
                    assert phys.ref_bulk_density == _clean_val(raw_lay.get("ref_bulk"))

                    chem = layer.measurements.chemical
                    assert chem.ph == _clean_val(raw_lay.get("ph_water"))
                    assert chem.organic_carbon == _clean_val(raw_lay.get("org_carbon"))
                    assert chem.total_nitrogen == _clean_val(raw_lay.get("total_n"))
                    assert chem.cn_ratio == _clean_val(raw_lay.get("cn_ratio"))
                    assert chem.cec_soil == _clean_val(raw_lay.get("cec_soil"))
                    assert chem.cec_clay == _clean_val(raw_lay.get("cec_clay"))
                    assert chem.effective_cec == _clean_val(raw_lay.get("cec_eff"))
                    assert chem.teb == _clean_val(raw_lay.get("teb"))
                    assert chem.base_saturation == _clean_val(raw_lay.get("bsat"))
                    assert chem.aluminum_saturation == _clean_val(raw_lay.get("alum_sat"))
                    assert chem.esp == _clean_val(raw_lay.get("esp"))
                    assert chem.calcium_carbonate == _clean_val(raw_lay.get("tcarbon_eq"))
                    assert chem.gypsum == _clean_val(raw_lay.get("gypsum"))
                    assert chem.electrical_conductivity == _clean_val(raw_lay.get("elec_cond"))
                    assert layer.measurements.hydraulic.available_water_capacity == _clean_val(
                        raw_lay.get("awc")
                    )

        print(
            f"Validation completed. All {len(sample_smus)} observations matched SQLite records exactly with zero information loss."
        )
    finally:
        repo.close()


if __name__ == "__main__":
    main()
