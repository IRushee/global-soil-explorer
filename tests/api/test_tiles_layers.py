"""Unit and API integration tests for vector tile integrity and HWSD v2.0 layers."""

import sqlite3
import struct
from collections.abc import Generator
from pathlib import Path

import mapbox_vector_tile  # type: ignore[import-untyped]
import pytest
from backend.api.app import create_app
from backend.processing.tile_generator import (
    _EMPTY_TILE_BYTES,
    _EMPTY_TILE_ETAG,
    TileGenerator,
    _map_drainage,
    _map_float,
    _map_koppen,
    _map_root_depth,
    _map_texture,
    _map_texture_usda,
    _map_wrb,
)
from backend.spatial.compressed_raster import build_bilz_from_raster
from fastapi.testclient import TestClient


def _write_world_hdr(hdr_path: Path) -> None:
    """Write a 4x4 global geographic header matching test_multi_device_edge_cases."""
    hdr_path.write_text(
        "ncols 4\nnrows 4\nnbits 16\nnodata 65535\n"
        "ulxmap -135.0\nulymap 67.5\nxdim 90.0\nydim 45.0\n"
    )


def _make_full_hwsd_db(db_path: Path) -> None:
    """Create a synthetic SQLite DB with HWSD2_SMU and all tile HWSD2_LAYERS columns."""
    conn = sqlite3.connect(str(db_path))
    conn.execute(
        'CREATE TABLE "HWSD2_SMU" ("HWSD2_SMU_ID" INTEGER PRIMARY KEY, '
        '"KOPPEN" TEXT, "COVERAGE" INTEGER, "WRB2_CODE" INTEGER)'
    )
    conn.execute(
        'CREATE TABLE "HWSD2_LAYERS" ('
        '"ID" TEXT PRIMARY KEY, "HWSD2_SMU_ID" INTEGER, "SEQUENCE" INTEGER, '
        '"SHARE" INTEGER, "LAYER" TEXT, "TOPDEP" REAL, "BOTDEP" REAL, '
        '"TEXTURE_USDA" INTEGER, "PH_WATER" REAL, "ORG_CARBON" REAL, '
        '"BULK" REAL, "COARSE" REAL, "CEC_SOIL" REAL, "BSAT" REAL, '
        '"DRAINAGE" TEXT, "WRB2" TEXT, "WRB4" TEXT, '
        '"SAND" REAL, "SILT" REAL, "CLAY" REAL, "AWC" REAL, '
        '"TOTAL_N" REAL, "ELEC_COND" REAL, "TCARBON_EQ" REAL, '
        '"GYPSUM" REAL, "ESP" REAL, "ROOT_DEPTH" INTEGER)'
    )
    conn.execute('INSERT INTO "HWSD2_SMU" VALUES (100, "Cfa", 1, 19)')
    conn.execute('INSERT INTO "HWSD2_SMU" VALUES (200, "ND", 1, 0)')
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("100_1_D1", 100, 1, 100, "D1", 0.0, 20.0, '
        '12, 6.5, 1.8, 1.35, 5.0, 18.0, 80.0, "MW", "LVh", "LV", '
        '55.0, 30.0, 15.0, 125.0, 1.2, 0.4, 2.5, 0.1, 1.5, 3)'
    )
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("100_1_D2", 100, 1, 100, "D2", 20.0, 40.0, '
        '8, 6.8, 0.9, 1.45, 7.0, 16.0, 82.0, "W", "CMo", "CM", '
        '40.0, 35.0, 25.0, -9.0, 0.7, 0.5, 3.0, 0.2, 2.0, -1)'
    )
    # SMU 200 has sentinel/non-soil values across properties
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("200_1_D1", 200, 1, 100, "D1", 0.0, 20.0, '
        '-9, -9.0, -4.0, -2.0, -1.0, -3.0, -8.0, "XX", "WR", "WR", '
        '-9.0, -9.0, -9.0, -9.0, -7.0, -6.0, -5.0, -4.0, -8.0, -1)'
    )
    conn.commit()
    conn.close()


@pytest.fixture
def layer_client(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Generator[TestClient, None, None]:
    """Provide a FastAPI TestClient backed by a 4x4 raster with SMU 100 and 200."""
    hdr_path = tmp_path / "test.hdr"
    _write_world_hdr(hdr_path)
    raw_bil = tmp_path / "test.bil"
    pixels = [65535] * 16
    # Tile (2, 2, 1) covers lon [0, 90], lat [0, 66.5] -> pixel index 6 (row 1, col 2)
    # Tile (2, 1, 1) covers lon [-90, 0], lat [0, 66.5] -> pixel index 5 (row 1, col 1)
    # Tile (2, 0, 0) is all nodata (ocean)
    pixels[6] = 100
    pixels[5] = 200
    raw_bil.write_bytes(struct.pack("<16H", *pixels))
    bilz_path = build_bilz_from_raster(raw_bil, hdr_path, tmp_path / "test.bilz")

    db_path = tmp_path / "test.db"
    _make_full_hwsd_db(db_path)

    monkeypatch.setenv("HWSD_BIL_PATH", str(bilz_path))
    monkeypatch.setenv("HWSD_HDR_PATH", str(hdr_path))
    monkeypatch.setenv("HWSD_DB_PATH", str(db_path))

    app = create_app()
    with TestClient(app) as client:
        yield client


def test_map_float_filters_hwsd_sentinels() -> None:
    """Verify _map_float drops None, NaN, inf, non-numeric, and HWSD negatives."""
    for sentinel in (-1, -4, -8, -9.0, float("nan"), float("inf"), "abc", None, True):
        assert _map_float(sentinel) is None

    assert _map_float(0) == 0.0
    assert _map_float("0.0") == 0.0
    assert _map_float("6.75") == 6.75


def test_map_drainage_seven_classes() -> None:
    """Verify _map_drainage preserves all 7 D_DRAINAGE classes and rejects unknowns."""
    expected = {
        "1": 1,
        "E": 1,
        "e": 1,
        "2": 2,
        "SE": 2,
        "3": 3,
        "W": 3,
        "4": 4,
        "MW": 4,
        "mw": 4,
        "5": 5,
        "I": 5,
        "6": 6,
        "P": 6,
        "7": 7,
        "VP": 7,
    }
    for raw, code in expected.items():
        assert _map_drainage(raw) == code

    for invalid in (None, "", "0", "8", "XX", "-9"):
        assert _map_drainage(invalid) is None


def test_map_wrb_all_32_classes_and_water_nodata() -> None:
    """Verify _map_wrb maps all 32 WRB_Class codes and ignores WR/ND/unknown."""
    expected_wrb = {
        "AC": 1,
        "AL": 2,
        "AN": 3,
        "AR": 4,
        "AT": 5,
        "CH": 6,
        "CL": 7,
        "CM": 8,
        "CR": 9,
        "FL": 10,
        "FR": 11,
        "GG": 12,
        "GL": 13,
        "GY": 14,
        "HS": 15,
        "KS": 17,
        "LP": 18,
        "LV": 19,
        "LX": 20,
        "NT": 21,
        "PH": 22,
        "PL": 23,
        "PT": 24,
        "PZ": 25,
        "RG": 26,
        "RT": 27,
        "SC": 28,
        "SN": 30,
        "ST": 31,
        "TC": 32,
        "UM": 33,
        "VR": 34,
    }
    assert len(expected_wrb) == 32
    for symbol, class_id in expected_wrb.items():
        assert _map_wrb(symbol) == class_id
        assert _map_wrb(f"{symbol.lower()}h") == class_id

    for excluded in ("WR", "wr", "ND", "nd", "X", "", None, "UNKNOWN"):
        assert _map_wrb(excluded) is None


def test_map_texture_and_usda_and_root_depth_and_koppen() -> None:
    """Verify texture compat, exact 1..13 USDA, 1..4 root depth, and Koppen A..E."""
    assert _map_texture(12) == 1
    assert _map_texture(13) == 1
    assert _map_texture(3) == 3
    assert _map_texture(8) == 3
    assert _map_texture(5) == 2
    for invalid in (0, -1, 14, 3.5, None, "bad"):
        assert _map_texture(invalid) is None

    for code in range(1, 14):
        assert _map_texture_usda(code) == code
        assert _map_texture_usda(str(code)) == code
    for invalid in (0, -9, 14, 1.5, None, "bad", True):
        assert _map_texture_usda(invalid) is None

    for code in range(1, 5):
        assert _map_root_depth(code) == code
    for invalid in (0, -1, 5, 2.5, None, True):
        assert _map_root_depth(invalid) is None

    assert _map_koppen("A") == 1
    assert _map_koppen("bwh") == 2
    assert _map_koppen("Cfa") == 3
    assert _map_koppen("D") == 4
    assert _map_koppen("et") == 5
    for invalid in (None, "", "ND", "F", "1"):
        assert _map_koppen(invalid) is None


def test_tile_generator_new_layers_and_null_polygon_omission(tmp_path: Path) -> None:
    """Verify new HWSD layers, D2 profile-level behavior, and null polygon omission."""
    hdr_path = tmp_path / "test.hdr"
    _write_world_hdr(hdr_path)
    raw_bil = tmp_path / "test.bil"
    pixels = [65535] * 16
    pixels[5] = 200  # sentinel-only SMU
    pixels[6] = 100  # valid SMU
    raw_bil.write_bytes(struct.pack("<16H", *pixels))
    bilz_path = build_bilz_from_raster(raw_bil, hdr_path, tmp_path / "test.bilz")

    db_path = tmp_path / "test.db"
    _make_full_hwsd_db(db_path)

    gen = TileGenerator(bilz_path, db_path)
    try:
        # Profile-level layers (AWC, ROOT_DEPTH) and SMU-level (KOPPEN) work at D2
        d2_caches = gen.load_layer_caches(
            [
                "hwsd_texture_usda",
                "hwsd_sand",
                "hwsd_silt",
                "hwsd_clay",
                "hwsd_awc",
                "hwsd_total_n",
                "hwsd_ec",
                "hwsd_caco3",
                "hwsd_gypsum",
                "hwsd_esp",
                "hwsd_root_depth",
                "hwsd_koppen",
                "hwsd_wrb",
            ],
            horizon="D2",
        )
        assert d2_caches["hwsd_texture_usda"] == {100: 8}
        assert d2_caches["hwsd_sand"] == {100: 40.0}
        assert d2_caches["hwsd_silt"] == {100: 35.0}
        assert d2_caches["hwsd_clay"] == {100: 25.0}
        assert d2_caches["hwsd_awc"] == {100: 125.0}
        assert d2_caches["hwsd_total_n"] == {100: 0.7}
        assert d2_caches["hwsd_ec"] == {100: 0.5}
        assert d2_caches["hwsd_caco3"] == {100: 3.0}
        assert d2_caches["hwsd_gypsum"] == {100: 0.2}
        assert d2_caches["hwsd_esp"] == {100: 2.0}
        assert d2_caches["hwsd_root_depth"] == {100: 3}
        assert d2_caches["hwsd_koppen"] == {100: 3}
        assert d2_caches["hwsd_wrb"] == {100: 8}

        # Tile z=0 contains both SMU 100 (valid) and SMU 200 (all sentinel/WR/ND);
        # SMU 200 must be omitted from the encoded MVT.
        mvt = gen.generate_tile(0, 0, 0, {"hwsd_awc": d2_caches["hwsd_awc"]})
        decoded = mapbox_vector_tile.decode(mvt)
        features = decoded["soil"]["features"]
        assert len(features) == 1
        assert features[0]["properties"] == {"smu_id": 100, "awc_mm": 125.0}

        # Empty active cache on a land tile yields _EMPTY_TILE_BYTES
        assert gen.tile_has_land(0, 0, 0) is True
        assert gen.generate_tile(0, 0, 0, {"hwsd_ph": {}}) == _EMPTY_TILE_BYTES
    finally:
        gen.close()


def test_tile_generator_missing_columns_graceful_fallback(tmp_path: Path) -> None:
    """Verify minimal SQLite DBs missing new columns/tables return empty dicts."""
    hdr_path = tmp_path / "test.hdr"
    _write_world_hdr(hdr_path)
    raw_bil = tmp_path / "test.bil"
    raw_bil.write_bytes(struct.pack("<16H", *([65535] * 16)))
    bilz_path = build_bilz_from_raster(raw_bil, hdr_path, tmp_path / "test.bilz")

    db_path = tmp_path / "minimal.db"
    conn = sqlite3.connect(str(db_path))
    conn.execute(
        'CREATE TABLE "HWSD2_LAYERS" ("ID" TEXT PRIMARY KEY, "HWSD2_SMU_ID" INTEGER, '
        '"SEQUENCE" INTEGER, "LAYER" TEXT, "PH_WATER" REAL)'
    )
    conn.execute('INSERT INTO "HWSD2_LAYERS" VALUES ("100_1_D1", 100, 1, "D1", 6.1)')
    conn.commit()
    conn.close()

    gen = TileGenerator(bilz_path, db_path)
    try:
        caches = gen.load_layer_caches(["hwsd_ph", "hwsd_awc", "hwsd_koppen"], "D1")
        assert caches == {"hwsd_ph": {100: 6.1}, "hwsd_awc": {}, "hwsd_koppen": {}}
        assert gen.load_layer_cache("hwsd_koppen", "D1") == {}
        assert gen.tile_has_land(2, 0, 0) is False
    finally:
        gen.close()


def test_api_land_vs_ocean_empty_cache_isolation(
    layer_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verify empty land tile at missing horizon D6 does not poison D1 or WRB."""
    # Land tile (2, 2, 1) has SMU 100 at D1, nothing at D6
    res_d6 = layer_client.get("/v1/tiles/hwsd_ph/2/2/1.mvt?horizon=D6")
    assert res_d6.status_code == 200
    assert res_d6.content == _EMPTY_TILE_BYTES
    assert res_d6.headers.get("ETag") == _EMPTY_TILE_ETAG

    # D1 and WRB on the same coordinate (2, 2, 1) must still return populated MVTs
    res_d1 = layer_client.get("/v1/tiles/hwsd_ph/2/2/1.mvt?horizon=D1")
    assert res_d1.status_code == 200
    assert res_d1.content != _EMPTY_TILE_BYTES
    decoded_ph = mapbox_vector_tile.decode(res_d1.content)
    assert decoded_ph["soil"]["features"][0]["properties"] == {
        "smu_id": 100,
        "ph": 6.5,
    }

    res_wrb = layer_client.get("/v1/tiles/hwsd_wrb/2/2/1.mvt?horizon=D1")
    assert res_wrb.status_code == 200
    decoded_wrb = mapbox_vector_tile.decode(res_wrb.content)
    assert decoded_wrb["soil"]["features"][0]["properties"] == {
        "smu_id": 100,
        "wrb_group": 19,
    }

    # New layers serve via router with proper MVT property keys
    res_koppen = layer_client.get("/v1/tiles/hwsd_koppen/2/2/1.mvt?horizon=D2")
    assert res_koppen.status_code == 200
    decoded_koppen = mapbox_vector_tile.decode(res_koppen.content)
    assert decoded_koppen["soil"]["features"][0]["properties"] == {
        "smu_id": 100,
        "koppen_class": 3,
    }

    res_awc = layer_client.get("/v1/tiles/hwsd_awc/2/2/1.mvt?horizon=D2")
    assert res_awc.status_code == 200
    decoded_awc = mapbox_vector_tile.decode(res_awc.content)
    assert decoded_awc["soil"]["features"][0]["properties"] == {
        "smu_id": 100,
        "awc_mm": 125.0,
    }

    # Repeat D6 request should hit per-key tile_cache without re-generating
    tile_gen = layer_client.app.state.tile_generator  # type: ignore[union-attr]

    def _fail_generate(*args: object, **kwargs: object) -> bytes:
        raise AssertionError("Expected tile_cache hit for cached empty land tile")

    monkeypatch.setattr(tile_gen, "generate_tile", _fail_generate)
    res_d6_cached = layer_client.get("/v1/tiles/hwsd_ph/2/2/1.mvt?horizon=D6")
    assert res_d6_cached.status_code == 200
    assert res_d6_cached.content == _EMPTY_TILE_BYTES


def test_overview_smu_cache_reuses_decoded_grid(
    layer_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verify z<=3 tiles reuse decoded uint16 SMU grids across layers and horizons."""
    tile_gen = layer_client.app.state.tile_generator  # type: ignore[union-attr]
    res_first = layer_client.get("/v1/tiles/hwsd_ph/1/1/0.mvt?horizon=D1")
    assert res_first.status_code == 200
    assert (1, 1, 0) in tile_gen._overview_smu_cache

    def _fail_read(*args: object, **kwargs: object) -> object:
        raise AssertionError("Expected overview SMU cache hit on layer/horizon switch")

    monkeypatch.setattr(tile_gen, "_load_tile_grid_direct_np", _fail_read)
    monkeypatch.setattr(tile_gen, "_load_tile_grid_stencil_np", _fail_read)
    res_second = layer_client.get("/v1/tiles/hwsd_awc/1/1/0.mvt?horizon=D2")
    assert res_second.status_code == 200
    assert res_second.content != _EMPTY_TILE_BYTES
