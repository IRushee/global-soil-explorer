"""Tests verifying scientific, NoData, zonal weighting, and API lookup fixes."""

from __future__ import annotations

import math
import sqlite3
import struct
from pathlib import Path

import mapbox_vector_tile  # type: ignore[import-untyped]
import shapely  # type: ignore[import-untyped]
from backend.api.app import create_app
from backend.application.service import ApplicationService
from backend.application.zonal_statistics import ZonalStatisticsService
from backend.domain import (
    ChemicalProperties,
    Coordinate,
    HydraulicProperties,
    LayerMeasurements,
    PhysicalProperties,
    SoilClassification,
    SoilLayer,
    SoilObservation,
    SoilProfile,
)
from backend.domain.value_objects.study_area import BoundingBoxStudyArea
from backend.processing.tile_generator import (
    TILE_EXTENT,
    TileGenerator,
    _build_slab_ring_index,
    _encode_mvt_tile,
    _point_in_ring,
    _point_in_slab_index,
    _tile_grid_size,
    _trace_grid_polygons,
)
from backend.repository.sqlite_repository import SQLiteSoilObservationRepository
from backend.spatial.compressed_raster import build_bilz_from_raster
from fastapi.testclient import TestClient


def _write_world_hdr(hdr_path: Path) -> None:
    hdr_path.write_text(
        "ncols 4\nnrows 4\nnbits 16\nnodata 65535\n"
        "ulxmap -135.0\nulymap 67.5\nxdim 90.0\nydim 45.0\n"
    )


def _create_scientific_db(db_path: Path) -> None:
    conn = sqlite3.connect(str(db_path))
    conn.execute(
        'CREATE TABLE "D_WRB4" ("CODE" TEXT, "VALUE" TEXT)'
    )
    conn.execute(
        'CREATE TABLE "D_WRB2" ("CODE" TEXT, "VALUE" TEXT)'
    )
    conn.execute(
        'CREATE TABLE "D_FAO90" ("CODE" TEXT, "VALUE" TEXT)'
    )
    conn.execute(
        'CREATE TABLE "D_KOPPEN" ("CODE" TEXT, "VALUE" TEXT)'
    )
    conn.execute(
        'CREATE TABLE "D_DRAINAGE" ("CODE" TEXT, "VALUE" TEXT)'
    )
    conn.execute(
        'CREATE TABLE "D_SWR" ("CODE" INTEGER, "VALUE" TEXT)'
    )
    conn.execute(
        'CREATE TABLE "D_IL" ("CODE" INTEGER, "VALUE" TEXT)'
    )
    conn.execute(
        'CREATE TABLE "D_ROOT_DEPTH" ("CODE" INTEGER, "VALUE" TEXT)'
    )
    conn.execute(
        'CREATE TABLE "D_ROOTS" ("CODE" INTEGER, "VALUE" TEXT)'
    )
    conn.execute(
        'CREATE TABLE "D_PHASE" ("CODE" INTEGER, "VALUE" TEXT)'
    )
    conn.execute(
        'CREATE TABLE "D_ADD_PROP" ("CODE" INTEGER, "VALUE" TEXT)'
    )
    conn.execute(
        'CREATE TABLE "D_COVERAGE" ("CODE" INTEGER, "VALUE" TEXT)'
    )
    conn.execute(
        'CREATE TABLE "WRB_Library" ("ID_AezLibrary" INTEGER, "AezLibrary" TEXT)'
    )
    conn.execute(
        'CREATE TABLE "HWSD2_SMU" ("HWSD2_SMU_ID" INTEGER PRIMARY KEY, '
        '"KOPPEN" TEXT, "COVERAGE" INTEGER, "WRB2_CODE" INTEGER)'
    )
    conn.execute(
        'CREATE TABLE "HWSD2_LAYERS" ('
        '"ID" TEXT PRIMARY KEY, "HWSD2_SMU_ID" INTEGER, "SEQUENCE" INTEGER, '
        '"SHARE" INTEGER, "LAYER" TEXT, "TOPDEP" REAL, "BOTDEP" REAL, '
        '"WRB4" TEXT, "WRB2" TEXT, "FAO90" TEXT, '
        '"DRAINAGE" TEXT, "SWR" INTEGER, "IL" INTEGER, '
        '"ROOT_DEPTH" INTEGER, "ROOTS" INTEGER, "PHASE1" INTEGER, "PHASE2" INTEGER, '
        '"ADD_PROP" INTEGER, "TEXTURE_USDA" INTEGER, "TEXTURE_SOTER" TEXT, '
        '"SAND" REAL, "SILT" REAL, "CLAY" REAL, "PH_WATER" REAL, '
        '"AWC" REAL)'
    )

    conn.execute('INSERT INTO "D_WRB4" VALUES ("LVha", "Haplic Luvisols")')
    conn.execute('INSERT INTO "D_WRB2" VALUES ("CR", "Cryosols"), ("LV", "Luvisols")')
    conn.execute('INSERT INTO "D_FAO90" VALUES ("FLu", "Umbric Fluvisols")')
    conn.execute('INSERT INTO "D_KOPPEN" VALUES ("C", "Temperate")')
    conn.execute('INSERT INTO "D_DRAINAGE" VALUES ("W", "Well")')
    conn.execute('INSERT INTO "D_SWR" VALUES (0, "-"), (1, "Slightly wet")')
    conn.execute('INSERT INTO "D_IL" VALUES (0, "-")')
    conn.execute('INSERT INTO "D_ROOT_DEPTH" VALUES (1, "< 20 cm"), (3, "60-80 cm")')
    conn.execute('INSERT INTO "D_ROOTS" VALUES (0, "-")')
    conn.execute('INSERT INTO "D_PHASE" VALUES (0, "-")')
    conn.execute('INSERT INTO "D_ADD_PROP" VALUES (0, "None"), (2, "Gelic")')
    conn.execute('INSERT INTO "D_COVERAGE" VALUES (1, "Global")')
    conn.execute('INSERT INTO "WRB_Library" VALUES (1, "HWSD")')

    # SMU 101: Valid soil, shallow LPq (D1 has data, D2/D3 are empty -7)
    # WRB2_CODE=19 (!=1), WRB4="CRhi" -> fallback WRB2 "CR" ("Cryosols")
    # ADD_PROP=1 (unresolved code 1), 0-limitation codes (SWR/IL/ROOTS/PHASE1=0)
    conn.execute('INSERT INTO "HWSD2_SMU" VALUES (101, "C", 1, 19)')
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("101_1_D1", 101, 1, 75, "D1", 0.0, 20.0, "CRhi", "CR", "HSi", '
        '"W", 0, 0, 3, 0, 0, 0, 1, 5, "M", 40.0, 40.0, 20.0, 6.4, 140.0)'
    )
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("101_1_D2", 101, 1, 75, "D2", 20.0, 40.0, "CRhi", "CR", "HSi", '
        '"W", 0, 0, 3, 0, 0, 0, 1, -7, "-", -7.0, -7.0, -7.0, NULL, -7.0)'
    )
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("101_1_D3", 101, 1, 75, "D3", 40.0, 60.0, "CRhi", "CR", "HSi", '
        '"W", 0, 0, 3, 0, 0, 0, 1, -7, "-", -7.0, -7.0, -7.0, NULL, -7.0)'
    )

    # SMU 102: FAO90 fallback ("FLu"), two valid horizons -> trims to 2 layers
    # KOPPEN "D" is valid in domain (A..E), absent from D_KOPPEN -> fallback "D"
    conn.execute('INSERT INTO "HWSD2_SMU" VALUES (102, "D", 1, 24)')
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("102_1_D1", 102, 1, 60, "D1", 0.0, 20.0, "XXzz", "ZZ", "FLu", '
        '"W", 1, 0, 3, 0, 0, 0, 0, 5, "M", 40.0, 40.0, 20.0, 6.2, 110.0)'
    )
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("102_1_D2", 102, 1, 60, "D2", 20.0, 40.0, "XXzz", "ZZ", "FLu", '
        '"W", 1, 0, 3, 0, 0, 0, 0, 5, "M", 38.0, 42.0, 20.0, 6.5, NULL)'
    )
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("102_1_D3", 102, 1, 60, "D3", 40.0, 60.0, "XXzz", "ZZ", "FLu", '
        '"W", 1, 0, 3, 0, 0, 0, 0, -7, "-", -7.0, -7.0, -7.0, NULL, -7.0)'
    )

    # Non-soil SMUs for mask codes 2..6 + AWC/ROOT_DEPTH/SHARE exclusion
    # SMU 202: Bare rock (FAO90='RK', AWC=0, ROOT_DEPTH=1, PH_WATER=NULL)
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("202_1_D1", 202, 1, 100, "D1", 0.0, 20.0, "LPnt", "LP", "RK", '
        '"W", 0, 0, 1, 0, 0, 0, 0, -9, "-", -9.0, -9.0, -9.0, NULL, 0.0)'
    )
    # SMU 203: Dunes (FAO90='DS')
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("203_1_D1", 203, 1, 100, "D1", 0.0, 20.0, "ARpr", "AR", "DS", '
        '"W", 0, 0, 1, 0, 0, 0, 0, -9, "-", -9.0, -9.0, -9.0, NULL, 0.0)'
    )
    # SMU 204: Inland water / Salt flats (WRB2='WR' and FAO90='ST')
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("204_1_D1", 204, 1, 100, "D1", 0.0, 20.0, "WR", "WR", "WR", '
        '"W", 0, 0, 1, 0, 0, 0, 0, -9, "-", -9.0, -9.0, -9.0, NULL, 0.0)'
    )
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("214_1_D1", 214, 1, 100, "D1", 0.0, 20.0, "SCjz", "SC", "ST", '
        '"W", 0, 0, 1, 0, 0, 0, 0, -9, "-", -9.0, -9.0, -9.0, NULL, 0.0)'
    )
    # SMU 205: Glaciers (WRB2='GG', even with non-null PH_WATER)
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("205_1_D1", 205, 1, 100, "D1", 0.0, 20.0, "GG", "GG", "GG", '
        '"W", 0, 0, 1, 0, 0, 0, 0, -9, "-", -9.0, -9.0, -9.0, 6.7, 0.0)'
    )
    # SMU 206: Urban / Islands / NoData (FAO90='UR', WRB2='ND') + missing survey D1
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("206_1_D1", 206, 1, 100, "D1", 0.0, 20.0, "TC", "TC", "UR", '
        '"W", 0, 0, 1, 0, 0, 0, 0, -9, "-", -9.0, -9.0, -9.0, NULL, 0.0)'
    )
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("216_1_D1", 216, 1, 100, "D1", 0.0, 20.0, "LVha", "LV", "LVh", '
        '"W", 0, 0, 1, 0, 0, 0, 0, -9, "-", -9.0, -9.0, -9.0, NULL, 0.0)'
    )
    # SMU 222: Bare rock detected via WRB4 starting with 'LPnt' even without FAO90='RK'
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("222_1_D1", 222, 1, 100, "D1", 0.0, 20.0, "LPnt", "LP", "LPq", '
        '"W", 0, 0, 1, 0, 0, 0, 0, -9, "-", -9.0, -9.0, -9.0, NULL, 0.0)'
    )
    conn.commit()
    conn.close()


def test_tile_generator_non_soil_exclusion_mask_and_share(tmp_path: Path) -> None:
    """Verify non-soil exclusion for AWC/ROOT_DEPTH/SHARE and mask codes 1..6."""
    hdr_path = tmp_path / "test.hdr"
    _write_world_hdr(hdr_path)
    raw_bil = tmp_path / "test.bil"
    pixels = [65535] * 16
    pixels[5] = 101  # valid soil
    pixels[6] = 202  # bare rock
    pixels[9] = 205  # glacier
    raw_bil.write_bytes(struct.pack("<16H", *pixels))
    bilz_path = build_bilz_from_raster(raw_bil, hdr_path, tmp_path / "test.bilz")

    db_path = tmp_path / "test.db"
    _create_scientific_db(db_path)

    gen = TileGenerator(bilz_path, db_path)
    try:
        d1 = gen.load_layer_caches(
            ["hwsd_awc", "hwsd_root_depth", "hwsd_share", "hwsd_mask"], "D1"
        )
        # Only valid soil SMU 101 (and 102) appear in AWC, ROOT_DEPTH, SHARE
        assert d1["hwsd_awc"] == {101: 140.0, 102: 110.0}
        assert d1["hwsd_root_depth"] == {101: 3, 102: 3}
        assert d1["hwsd_share"] == {101: 75.0, 102: 60.0}

        # D1 mask: 101/102 omitted; 202/222->2, 203->3, 204/214->4, 205->5, 206/216->6
        assert 101 not in d1["hwsd_mask"]
        assert 102 not in d1["hwsd_mask"]
        assert d1["hwsd_mask"][202] == 2
        assert d1["hwsd_mask"][222] == 2
        assert d1["hwsd_mask"][203] == 3
        assert d1["hwsd_mask"][204] == 4
        assert d1["hwsd_mask"][214] == 4
        assert d1["hwsd_mask"][205] == 5
        assert d1["hwsd_mask"][206] == 6
        assert d1["hwsd_mask"][216] == 6

        # D2: SMU 101 shallow (bedrock -> mask 1), SMU 102 valid -> omitted;
        # SHARE stays queried at D1 even when horizon='D2'
        d2 = gen.load_layer_caches(["hwsd_mask", "hwsd_share"], "D2")
        assert d2["hwsd_mask"][101] == 1
        assert 102 not in d2["hwsd_mask"]
        assert d2["hwsd_share"] == {101: 75.0, 102: 60.0}

        # MVT encoding emits mask_code for masked units and omits SMU 101 at D1
        mvt_mask_d1 = gen.generate_tile(0, 0, 0, {"hwsd_mask": d1["hwsd_mask"]})
        feats_d1 = {
            f["id"]: f["properties"]
            for f in mapbox_vector_tile.decode(mvt_mask_d1)["soil"]["features"]
        }
        assert 101 not in feats_d1
        assert feats_d1[202] == {"smu_id": 202, "mask_code": 2}
        assert feats_d1[205] == {"smu_id": 205, "mask_code": 5}

        # MVT encoding for hwsd_share emits share_pct only for valid soil SMU 101
        mvt_share = gen.generate_tile(0, 0, 0, {"hwsd_share": d1["hwsd_share"]})
        feats_share = {
            f["id"]: f["properties"]
            for f in mapbox_vector_tile.decode(mvt_share)["soil"]["features"]
        }
        assert feats_share == {101: {"smu_id": 101, "share_pct": 75.0}}
    finally:
        gen.close()


def test_tile_generator_uncompressed_bil_hdr_parsing_and_fallback(
    tmp_path: Path,
) -> None:
    """Verify uncompressed .bil reads companion .hdr or uses global defaults."""
    db_path = tmp_path / "minimal.db"
    conn = sqlite3.connect(str(db_path))
    conn.execute(
        'CREATE TABLE "HWSD2_LAYERS" ("ID" TEXT PRIMARY KEY, "HWSD2_SMU_ID" INTEGER, '
        '"SEQUENCE" INTEGER, "LAYER" TEXT, "AWC" REAL)'
    )
    conn.execute('INSERT INTO "HWSD2_LAYERS" VALUES ("100_1_D1", 100, 1, "D1", 95.0)')
    conn.commit()
    conn.close()

    # 1. With .hdr file: custom 4x4 grid
    bil_with_hdr = tmp_path / "custom.bil"
    _write_world_hdr(tmp_path / "custom.hdr")
    pixels = [65535] * 16
    pixels[5] = 100
    bil_with_hdr.write_bytes(struct.pack("<16H", *pixels))

    gen_hdr = TileGenerator(bil_with_hdr, db_path)
    try:
        assert gen_hdr.ncols == 4
        assert gen_hdr.nrows == 4
        assert gen_hdr.xdim == 90.0
        assert gen_hdr.ydim == 45.0
        assert gen_hdr.nodata == 65535
        assert gen_hdr.min_lon == -180.0
        assert gen_hdr.max_lat == 90.0
        # Minimal DB lacking WRB2/FAO90/PH_WATER still loads AWC cleanly
        assert gen_hdr.load_layer_cache("hwsd_awc", "D1") == {100: 95.0}
        mvt = gen_hdr.generate_tile(0, 0, 0, {"hwsd_awc": {100: 95.0}})
        decoded = mapbox_vector_tile.decode(mvt)
        assert decoded["soil"]["features"][0]["properties"] == {
            "smu_id": 100,
            "awc_mm": 95.0,
        }
    finally:
        gen_hdr.close()

    # 2. Without .hdr file: falls back to global defaults
    bil_no_hdr = tmp_path / "no_hdr.bil"
    bil_no_hdr.write_bytes(b"\x00\x00" * 16)
    gen_default = TileGenerator(bil_no_hdr, db_path)
    try:
        assert gen_default.ncols == 43200
        assert gen_default.nrows == 21600
        assert gen_default.nodata == 65535
        assert gen_default.min_lon == -180.0
        assert gen_default.max_lat == 90.0
    finally:
        gen_default.close()


def test_zonal_statistics_weighted_area_and_awc_fixes() -> None:
    """Verify share weighting, cos(lat) area, non-soil AWC skip, and D1 fallback."""

    def _make_obs(
        profiles: tuple[SoilProfile, ...],
    ) -> SoilObservation:
        return SoilObservation(coordinate=Coordinate(0.0, 0.0), profiles=profiles)

    # SMU 1 (at lat ~ 0°): 80% Fluvisols (pH=5.0, AWC=100 at D1 only),
    # 20% Luvisols (pH=8.0, AWC=200 at D1 only)
    obs_low_lat = _make_obs(
        (
            SoilProfile(
                classification=SoilClassification("WRB", "FL", "Fluvisols"),
                composition_share=80.0,
                layers=(
                    SoilLayer(
                        0.0,
                        20.0,
                        (),
                        measurements=LayerMeasurements(
                            PhysicalProperties(sand=40.0),
                            ChemicalProperties(ph=5.0),
                            HydraulicProperties(available_water_capacity=100.0),
                        ),
                    ),
                    SoilLayer(
                        20.0,
                        40.0,
                        (),
                        measurements=LayerMeasurements(
                            PhysicalProperties(sand=40.0),
                            ChemicalProperties(ph=5.2),
                            HydraulicProperties(available_water_capacity=None),
                        ),
                    ),
                ),
            ),
            SoilProfile(
                classification=SoilClassification("WRB", "LV", "Luvisols"),
                composition_share=20.0,
                layers=(
                    SoilLayer(
                        0.0,
                        20.0,
                        (),
                        measurements=LayerMeasurements(
                            PhysicalProperties(sand=30.0),
                            ChemicalProperties(ph=8.0),
                            HydraulicProperties(available_water_capacity=200.0),
                        ),
                    ),
                ),
            ),
        )
    )

    # SMU 2 (at lat ~ 60° where cos(60°) = 0.5):
    # Profile A has composition_share=None (defaults to 100.0) and pH=7.0
    # Profile B is non-soil with AWC=0.0 and empty measurements -> skipped for AWC
    obs_high_lat = _make_obs(
        (
            SoilProfile(
                classification=SoilClassification("WRB", "CH", "Chernozems"),
                composition_share=None,
                layers=(
                    SoilLayer(
                        0.0,
                        20.0,
                        (),
                        measurements=LayerMeasurements(
                            PhysicalProperties(sand=35.0),
                            ChemicalProperties(ph=7.0),
                            HydraulicProperties(available_water_capacity=150.0),
                        ),
                    ),
                ),
            ),
            SoilProfile(
                classification=SoilClassification("WRB", "WR", "Open Water"),
                composition_share=100.0,
                layers=(
                    SoilLayer(
                        0.0,
                        20.0,
                        (),
                        measurements=LayerMeasurements(
                            PhysicalProperties(),
                            ChemicalProperties(),
                            HydraulicProperties(available_water_capacity=0.0),
                        ),
                    ),
                ),
            ),
        )
    )

    class _FakeSpatialLookup:
        def resolve(self, coord: Coordinate) -> int:
            return 1 if coord.latitude < 30.0 else 2

    class _FakeRepo:
        def get_by_key(
            self, key: int, coordinate: Coordinate | None = None
        ) -> SoilObservation:
            return obs_low_lat if key == 1 else obs_high_lat

    app_svc = ApplicationService(
        spatial_lookup=_FakeSpatialLookup(),  # type: ignore[arg-type]
        repository=_FakeRepo(),  # type: ignore[arg-type]
    )
    zonal = ZonalStatisticsService(app_svc)

    # cell_size_deg=60.0 over [-15, 75] yields sample latitudes 15.0 and 75.0 deg
    area = BoundingBoxStudyArea(
        id="lat_test",
        name="Lat Test",
        min_lat=-15.0,
        min_lon=0.0,
        max_lat=75.0,
        max_lon=60.0,
    )

    res_ph = zonal.compute_zonal_statistics(
        area, "ph", depth_layer="D1", cell_size_deg=60.0
    )
    w_low = math.cos(math.radians(15.0))
    w_high = math.cos(math.radians(75.0))
    # Weighted pH observations: (5.0, 80*w_low), (8.0, 20*w_low), (7.0, 100*w_high)
    weights_ph = [80.0 * w_low, 20.0 * w_low, 100.0 * w_high]
    vals_ph = [5.0, 8.0, 7.0]
    exp_mean_ph = sum(w * v for w, v in zip(weights_ph, vals_ph)) / sum(weights_ph)
    exp_std_ph = math.sqrt(
        sum(w * (v - exp_mean_ph) ** 2 for w, v in zip(weights_ph, vals_ph))
        / sum(weights_ph)
    )
    assert res_ph["count"] == 3
    assert res_ph["mean"] == round(exp_mean_ph, 4)
    assert res_ph["std_dev"] == round(exp_std_ph, 4)
    assert res_ph["min"] == 5.0
    assert res_ph["max"] == 8.0
    # 80 * cos(15) (~77.27) > 100 * cos(75) (~25.88) -> Fluvisols dominates
    assert res_ph["dominant_soil_class"] == "Fluvisols"

    # AWC at D2: non-soil AWC=0 skipped, and D1 topsoil AWC used as fallback across D2!
    res_awc_d2 = zonal.compute_zonal_statistics(
        area, "awc", depth_layer="D2", cell_size_deg=60.0
    )
    weights_awc = [80.0 * w_low, 20.0 * w_low, 100.0 * w_high]
    vals_awc = [100.0, 200.0, 150.0]
    exp_mean_awc = sum(w * v for w, v in zip(weights_awc, vals_awc)) / sum(weights_awc)
    assert res_awc_d2["count"] == 3
    assert res_awc_d2["min"] == 100.0  # non-soil AWC=0.0 was skipped!
    assert res_awc_d2["max"] == 200.0
    assert res_awc_d2["mean"] == round(exp_mean_awc, 4)


def _setup_scientific_fixture(tmp_path: Path) -> tuple[Path, Path, Path]:
    """Build tiny self-contained .hdr, .bilz, and SQLite DB for scientific tests."""
    hdr_path = tmp_path / "test.hdr"
    _write_world_hdr(hdr_path)
    raw_bil = tmp_path / "test.bil"
    pixels = [65535] * 16
    # row 1, col 2 (index 6 -> 22.5, 45.0) and row 1, col 1 (index 5 -> 22.5, -45.0)
    pixels[6] = 101
    pixels[5] = 102
    raw_bil.write_bytes(struct.pack("<16H", *pixels))
    bilz_path = build_bilz_from_raster(raw_bil, hdr_path, tmp_path / "test.bilz")

    db_path = tmp_path / "sci.db"
    _create_scientific_db(db_path)
    return bilz_path, hdr_path, db_path


def test_repository_scientific_fixes(tmp_path: Path) -> None:
    """Verify shallow trimming, WRB4/FAO90/WRB_Library fallbacks, and unresolved."""
    _, _, db_path = _setup_scientific_fixture(tmp_path)
    repo = SQLiteSoilObservationRepository(db_path)
    try:
        obs_101 = repo.get_by_key(101)
        assert len(obs_101.profiles[0].layers) == 1
        assert obs_101.profiles[0].layers[0].bottom_depth_cm == 20.0
        assert obs_101.metadata is not None
        assert obs_101.metadata.library == "HWSD"
        assert obs_101.profiles[0].classification.class_name == "Cryosols"

        obs_102 = repo.get_by_key(102)
        assert len(obs_102.profiles[0].layers) == 2
        assert obs_102.profiles[0].layers[-1].bottom_depth_cm == 40.0
        assert obs_102.profiles[0].classification.class_name == "Umbric Fluvisols"

        obs_204 = repo.get_by_key(204)
        assert len(obs_204.profiles[0].layers) == 1
        unresolved = repo._build_classification_from_values(
            "ZZ99", "ZZ", "ZZx", None, None
        )
        assert unresolved.class_name == "Unresolved classification ZZ99"
    finally:
        repo.close()


def test_soil_api_and_tiles_scientific_fixes(
    tmp_path: Path, monkeypatch: object
) -> None:
    """Verify /v1/soil lookup codes, /v1/tiles layers, and /v1/study-area cache."""
    bilz_path, hdr_path, db_path = _setup_scientific_fixture(tmp_path)
    mp = monkeypatch  # type: ignore[assignment]
    mp.setenv("HWSD_BIL_PATH", str(bilz_path))  # type: ignore[attr-defined]
    mp.setenv("HWSD_HDR_PATH", str(hdr_path))  # type: ignore[attr-defined]
    mp.setenv("HWSD_DB_PATH", str(db_path))  # type: ignore[attr-defined]

    app = create_app()
    with TestClient(app) as client:
        # SMU 101 at (22.5, 45.0): Koppen "C — Temperate", ADD_PROP=1, 0s suppressed
        res_101 = client.get("/v1/soil", params={"latitude": 22.5, "longitude": 45.0})
        assert res_101.status_code == 200
        payload_101 = res_101.json()
        assert payload_101["environmental_context"]["koppen_climate"] == "C — Temperate"

        prof_101 = payload_101["profiles"][0]
        assert prof_101["hydrologic_context"]["water_regime_description"] is None
        assert prof_101["hydrologic_context"]["codes"]["water_regime"] == 0
        assert prof_101["hydrologic_context"]["impermeable_layer_description"] is None
        assert prof_101["hydrologic_context"]["codes"]["impermeable_layer"] == 0

        limits_101 = prof_101["land_limitations"]
        assert limits_101["root_obstacles_description"] is None
        assert limits_101["codes"]["root_obstacles"] == 0
        assert limits_101["phase1_description"] is None
        assert limits_101["codes"]["phase1"] == 0
        assert (
            limits_101["additional_property_description"]
            == "Additional property modifier (code 1 — unresolved HWSD2 lookup)"
        )
        assert limits_101["codes"]["additional_property"] == 1

        # SMU 102 at (22.5, -45.0): ADD_PROP=0 -> None, missing Koppen "D" -> "D"
        res_102 = client.get("/v1/soil", params={"latitude": 22.5, "longitude": -45.0})
        assert res_102.status_code == 200
        payload_102 = res_102.json()
        assert payload_102["environmental_context"]["koppen_climate"] == "D"
        limits_102 = payload_102["profiles"][0]["land_limitations"]
        assert limits_102["additional_property_description"] is None
        assert limits_102["codes"]["additional_property"] == 0

        res_mask = client.get("/v1/tiles/hwsd_mask/2/1/1.mvt?horizon=D1")
        assert res_mask.status_code == 200
        res_share = client.get("/v1/tiles/hwsd_share/2/2/1.mvt?horizon=D2")
        assert res_share.status_code == 200
        decoded_share = mapbox_vector_tile.decode(res_share.content)
        assert decoded_share["soil"]["features"][0]["properties"] == {
            "smu_id": 101,
            "share_pct": 75.0,
        }

        res_z1 = client.post(
            "/v1/study-area/zonal-statistics",
            json={"study_area_id": "world", "property_name": "ph", "depth_layer": "D1"},
        )
        assert res_z1.status_code == 200
        res_z2 = client.post(
            "/v1/study-area/zonal-statistics",
            json={"study_area_id": "world", "property_name": "ph", "depth_layer": "D1"},
        )
        assert res_z2.status_code == 200
        assert res_z1.json() == res_z2.json()


def test_overview_stencil_majority_prevents_speck_flip(tmp_path: Path) -> None:
    """Verify overview z<=4 stencil voting rejects isolated stray pixels."""
    hdr_path = tmp_path / "dense.hdr"
    # 256x256 global raster triggers z=0 64x64 3x3 stencil mode (256 > 64*2)
    hdr_path.write_text(
        "ncols 256\nnrows 256\nnbits 16\nnodata 65535\n"
        "ulxmap -180.0\nulymap 90.0\nxdim 1.40625\nydim 0.703125\n"
    )
    raw_bil = tmp_path / "dense.bil"
    pixels = [101] * (256 * 256)
    # Plant a single stray 1-pixel inclusion (SMU 202) at center (row 128, col 128)
    pixels[128 * 256 + 128] = 202
    raw_bil.write_bytes(struct.pack(f"<{256 * 256}H", *pixels))
    bilz_path = build_bilz_from_raster(raw_bil, hdr_path, tmp_path / "dense.bilz")

    db_path = tmp_path / "dense.db"
    conn = sqlite3.connect(str(db_path))
    conn.execute(
        'CREATE TABLE "HWSD2_LAYERS" ("ID" TEXT PRIMARY KEY, "HWSD2_SMU_ID" INTEGER, '
        '"SEQUENCE" INTEGER, "LAYER" TEXT, "PH_WATER" REAL)'
    )
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("101_1_D1", 101, 1, "D1", 6.5), ("202_1_D1", 202, 1, "D1", 8.9)'
    )
    conn.commit()
    conn.close()

    gen = TileGenerator(bilz_path, db_path)
    try:
        ph_cache = gen.load_layer_cache("hwsd_ph", "D1")
        mvt_z0 = gen.generate_tile(0, 0, 0, {"hwsd_ph": ph_cache})
        decoded = mapbox_vector_tile.decode(mvt_z0)
        ids = {f["id"] for f in decoded["soil"]["features"]}
        assert ids == {101}
    finally:
        gen.close()


def test_native_grid_tracer_nested_holes_and_overview_256(tmp_path: Path) -> None:
    """Verify nested holes/islands trace validly and z=0 emits 256-grid cells."""
    assert _tile_grid_size(0) == 512
    assert _tile_grid_size(3) == 512
    assert _tile_grid_size(4) == 256

    # 8x8 grid: group 1 outer ring with 4x4 hole and diagonal hole pair; group 2 inside
    n = 8
    grid = [-1] * (n * n)
    for r in range(1, 7):
        for c in range(1, 7):
            grid[r * n + c] = 1
    for r in range(2, 5):
        for c in range(2, 5):
            grid[r * n + c] = -1
    grid[3 * n + 3] = 2  # Island of group 2 inside the hole of group 1

    polys = _trace_grid_polygons(grid, n, n, TILE_EXTENT // n)
    assert len(polys[1]) == 1 and len(polys[1][0]) == 2  # 1 outer ring + 1 hole
    assert len(polys[2]) == 1 and len(polys[2][0]) == 1  # inner island

    mvt_bytes = _encode_mvt_tile(
        [
            (1, {"smu_id": 1, "ph": 6.5}, polys[1]),
            (2, {"smu_id": 2, "ph": 7.5}, polys[2]),
        ]
    )
    decoded = mapbox_vector_tile.decode(mvt_bytes)
    feats = {f["id"]: f for f in decoded["soil"]["features"]}
    assert feats[1]["properties"] == {"smu_id": 1, "ph": 6.5}
    assert feats[2]["properties"] == {"smu_id": 2, "ph": 7.5}
    for feat in feats.values():
        coords = feat["geometry"]["coordinates"]
        geom = (
            shapely.Polygon(coords[0], coords[1:])
            if feat["geometry"]["type"] == "Polygon"
            else shapely.MultiPolygon([(p[0], p[1:]) for p in coords])
        )
        assert geom.is_valid

    # Checkerboard pinch-point grid forces branched loop splitting (has_branch=True)
    pinch_grid = [1 if (r == c) else -1 for r in range(4) for c in range(4)]
    pinch_polys = _trace_grid_polygons(pinch_grid, 4, 4, TILE_EXTENT // 4)
    assert len(pinch_polys[1]) == 4
    pinch_decoded = mapbox_vector_tile.decode(
        _encode_mvt_tile([(1, {"smu_id": 1}, pinch_polys[1])])
    )
    assert len(pinch_decoded["soil"]["features"]) == 1
    assert tmp_path.exists()


def test_slab_dp_ring_index_matches_ray_casting_with_multi_holes() -> None:
    """Verify DP scanline slab binary search matches _point_in_ring on complex grid."""
    n = 16
    step = TILE_EXTENT // n
    grid = [-1] * (n * n)
    # Build U-shaped concave outer ring + 4 separate holes (>=32 verts, >=4 holes)
    for r in range(1, 15):
        for c in range(1, 15):
            if r < 4 and 6 <= c <= 9:
                continue
            grid[r * n + c] = 1
    for r, c in ((5, 3), (5, 11), (11, 3), (11, 11)):
        grid[r * n + c] = -1
    # Separate smaller box so multiple exteriors trigger _assign_holes_to_exteriors
    grid[2 * n + 7] = 1

    polys = _trace_grid_polygons(grid, n, n, step)
    assert len(polys[1]) == 2  # large outer w/ 4 holes + small island box
    large_poly = max(polys[1], key=len)
    assert len(large_poly) == 5  # 1 exterior + 4 holes

    outer = large_poly[0]
    slab_idx = _build_slab_ring_index(outer)
    for r in range(n):
        for c in range(n):
            px = (c + 0.5) * step
            py = (r + 0.5) * step
            assert _point_in_slab_index(px, py, slab_idx) == _point_in_ring(
                px, py, outer
            )
