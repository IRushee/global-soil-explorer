"""Tests for multi-device, multi-browser, and API boundary edge cases."""

import sqlite3
import struct
from collections.abc import Generator
from pathlib import Path

import pytest
from backend.api.app import create_app
from backend.processing.tile_generator import _EMPTY_TILE_BYTES, _EMPTY_TILE_ETAG
from backend.spatial.compressed_raster import build_bilz_from_raster
from fastapi.testclient import TestClient


@pytest.fixture
def client(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Generator[TestClient, None, None]:
    """Provide a FastAPI TestClient backed by a tiny self-contained .bilz + DB."""
    hdr_path = tmp_path / "test.hdr"
    hdr_path.write_text(
        "ncols 4\nnrows 4\nnbits 16\nnodata 65535\n"
        "ulxmap -135.0\nulymap 67.5\nxdim 90.0\nydim 45.0\n"
    )
    raw_bil = tmp_path / "test.bil"
    pixels = [65535] * 16
    pixels[5] = 100
    raw_bil.write_bytes(struct.pack("<16H", *pixels))
    bilz_path = build_bilz_from_raster(raw_bil, hdr_path, tmp_path / "test.bilz")

    db_path = tmp_path / "test.db"
    conn = sqlite3.connect(str(db_path))
    conn.execute(
        'CREATE TABLE "HWSD2_SMU" ("HWSD2_SMU_ID" INTEGER PRIMARY KEY, '
        '"KOPPEN" TEXT, "COVERAGE" INTEGER, "WRB2_CODE" INTEGER)'
    )
    conn.execute(
        'CREATE TABLE "HWSD2_LAYERS" ("ID" TEXT PRIMARY KEY, "HWSD2_SMU_ID" INTEGER, '
        '"SEQUENCE" INTEGER, "SHARE" INTEGER, "LAYER" TEXT, "TOPDEP" REAL, '
        '"BOTDEP" REAL, "PH_WATER" REAL, "WRB4" TEXT)'
    )
    conn.execute('INSERT INTO "HWSD2_SMU" VALUES (100, "C", 1, 1)')
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("100_1_D1", 100, 1, 100, "D1", 0.0, 20.0, 6.5, "LV")'
    )
    conn.commit()
    conn.close()

    monkeypatch.setenv("HWSD_BIL_PATH", str(bilz_path))
    monkeypatch.setenv("HWSD_HDR_PATH", str(hdr_path))
    monkeypatch.setenv("HWSD_DB_PATH", str(db_path))

    app = create_app()
    with TestClient(app) as c:
        yield c


def test_multi_device_user_agent_headers(client: TestClient) -> None:
    """Verify backend handles requests from mobile and desktop User-Agents."""
    user_agents = [
        (
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
            "Mobile/15E148 Safari/604.1"
        ),
        (
            "Mozilla/5.0 (Linux; Android 14; SM-S918B) "
            "Chrome/120.0.6099.210 Mobile Safari/537.36"
        ),
        (
            "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:121.0) "
            "Gecko/20100101 Firefox/121.0"
        ),
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_2_1) Safari/605.1.15",
    ]

    for ua in user_agents:
        response = client.get("/v1/health", headers={"User-Agent": ua})
        assert response.status_code == 200
        assert response.json().get("status") == "healthy"


def test_boundary_coordinate_limits(client: TestClient) -> None:
    """Verify coordinate domain validation at extreme geographic limits."""
    res_valid = client.get("/v1/soil?latitude=0.0&longitude=0.0")
    assert res_valid.status_code in (200, 204)

    res_invalid_lat = client.get("/v1/soil?latitude=90.1&longitude=0.0")
    assert res_invalid_lat.status_code in (400, 422)

    res_invalid_lon = client.get("/v1/soil?latitude=0.0&longitude=180.1")
    assert res_invalid_lon.status_code in (400, 422)


def test_vector_tile_etag_conditional_caching(client: TestClient) -> None:
    """Verify HTTP ETag generation and 304 Not Modified conditional tile requests."""
    res1 = client.get("/v1/tiles/world/hwsd_ph/2/2/1.mvt")
    assert res1.status_code == 200

    etag = res1.headers.get("ETag")
    assert etag is not None

    res2 = client.get(
        "/v1/tiles/world/hwsd_ph/2/2/1.mvt",
        headers={"If-None-Match": etag},
    )
    assert res2.status_code == 304
    assert res2.headers.get("ETag") == etag


def test_vector_tile_empty_ocean_cross_layer_cache(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verify empty ocean coords skip DB/tile rendering across layers and horizons."""
    # First request to ocean tile (z=2, x=0, y=0) populates empty coord cache
    res1 = client.get("/v1/tiles/hwsd_ph/2/0/0.mvt?horizon=D1")
    assert res1.status_code == 200
    assert res1.content == _EMPTY_TILE_BYTES
    assert res1.headers.get("ETag") == _EMPTY_TILE_ETAG

    # Subsequent requests for other layers/horizons must not load DB or render tiles
    app_obj = client.app
    tile_gen = app_obj.state.tile_generator  # type: ignore[union-attr]

    def _fail(*args: object, **kwargs: object) -> object:
        raise AssertionError("Should not load layer cache or encode empty coord")

    monkeypatch.setattr(tile_gen, "load_layer_cache", _fail)
    monkeypatch.setattr(tile_gen, "generate_tile", _fail)

    res2 = client.get("/v1/tiles/hwsd_oc/2/0/0.mvt?horizon=D3")
    assert res2.status_code == 200
    assert res2.content == _EMPTY_TILE_BYTES
    assert res2.headers.get("ETag") == _EMPTY_TILE_ETAG

    res_304 = client.get(
        "/v1/tiles/hwsd_wrb/2/0/0.mvt?horizon=D5",
        headers={"If-None-Match": _EMPTY_TILE_ETAG},
    )
    assert res_304.status_code == 304
    assert res_304.headers.get("ETag") == _EMPTY_TILE_ETAG

    # Invalid layer on a cached ocean coord must still return 404
    res_404 = client.get("/v1/tiles/nonexistent_layer/2/0/0.mvt")
    assert res_404.status_code == 404
