"""Unit tests for StudyArea domain hierarchy and ZonalStatisticsService."""

import sqlite3
import struct
from collections.abc import Generator
from pathlib import Path

import pytest
from backend.api.app import create_app
from backend.domain.value_objects.coordinate import Coordinate
from backend.domain.value_objects.study_area import (
    AdministrativeStudyArea,
    BoundingBoxStudyArea,
    PolygonStudyArea,
)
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
    # Fill all 16 global quadrants with SMU 100 so India study area gets real stats
    raw_bil.write_bytes(struct.pack("<16H", *([100] * 16)))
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
        '("100_1_D1", 100, 1, 100, "D1", 0.0, 20.0, 6.5, "LV"), '
        '("100_1_D2", 100, 1, 100, "D2", 20.0, 40.0, 7.2, "LV")'
    )
    conn.commit()
    conn.close()

    monkeypatch.setenv("HWSD_BIL_PATH", str(bilz_path))
    monkeypatch.setenv("HWSD_HDR_PATH", str(hdr_path))
    monkeypatch.setenv("HWSD_DB_PATH", str(db_path))

    app = create_app()
    with TestClient(app) as c:
        yield c


def test_bounding_box_study_area() -> None:
    """Verify BoundingBoxStudyArea bounds, containment, and grid mask generator."""
    area = BoundingBoxStudyArea(
        id="test_bbox",
        name="Test Bounding Box",
        min_lat=10.0,
        min_lon=20.0,
        max_lat=15.0,
        max_lon=25.0,
    )

    assert area.bounding_box == (10.0, 20.0, 15.0, 25.0)
    assert area.contains(Coordinate(12.0, 22.0)) is True
    assert area.contains(Coordinate(5.0, 22.0)) is False

    mask = list(area.get_grid_mask(cell_size_deg=2.5))
    assert len(mask) > 0
    assert (11.25, 21.25) in mask or any(m[0] >= 10.0 for m in mask)


def test_polygon_study_area_ray_casting() -> None:
    """Verify PolygonStudyArea ray-casting point-in-polygon containment."""
    vertices = [(40.0, 10.0), (50.0, 10.0), (45.0, 20.0)]
    poly_area = PolygonStudyArea("test_poly", "Test Polygon", vertices)

    assert poly_area.contains(Coordinate(45.0, 12.0)) is True
    assert poly_area.contains(Coordinate(30.0, 5.0)) is False


def test_administrative_study_area() -> None:
    """Verify AdministrativeStudyArea metadata serializations."""
    admin_area = AdministrativeStudyArea(
        id="ind_area",
        name="India Region",
        iso_code="IND",
        min_lat=6.7,
        min_lon=68.1,
        max_lat=35.5,
        max_lon=97.4,
    )

    data = admin_area.to_dict()
    assert data["id"] == "ind_area"
    assert data["iso_code"] == "IND"
    assert data["bounds"] == [[68.1, 6.7], [97.4, 35.5]]


def test_study_area_api_endpoints(client: TestClient) -> None:
    """Verify FastAPI study-area endpoints and depth-filtered zonal statistics."""
    res_list = client.get("/v1/study-area")
    assert res_list.status_code == 200
    areas = res_list.json()["data"]
    assert len(areas) >= 2
    area_ids = [a["id"] for a in areas]
    assert "world" in area_ids
    assert "india" in area_ids

    res_world = client.get("/v1/study-area/world")
    assert res_world.status_code == 200
    assert res_world.json()["id"] == "world"

    res_zonal_d1 = client.post(
        "/v1/study-area/zonal-statistics",
        json={"study_area_id": "india", "property_name": "ph", "depth_layer": "D1"},
    )
    assert res_zonal_d1.status_code == 200
    data_d1 = res_zonal_d1.json()["data"]
    assert data_d1["study_area_id"] == "india"
    assert data_d1["property_name"] == "ph"
    assert data_d1["count"] > 0
    assert data_d1["mean"] == 6.5

    res_zonal_d2 = client.post(
        "/v1/study-area/zonal-statistics",
        json={"study_area_id": "india", "property_name": "ph", "depth_layer": "D2"},
    )
    assert res_zonal_d2.status_code == 200
    assert res_zonal_d2.json()["data"]["mean"] == 7.2

    res_poly = client.post(
        "/v1/study-area/zonal-statistics",
        json={
            "polygon_coordinates": [[10.0, 20.0], [15.0, 20.0], [15.0, 25.0]],
            "property_name": "ph",
            "depth_layer": "D1",
        },
    )
    assert res_poly.status_code == 200
    assert res_poly.json()["data"]["study_area_id"] == "custom_polygon"
    assert res_poly.json()["data"]["mean"] == 6.5

    res_bad_poly = client.post(
        "/v1/study-area/zonal-statistics",
        json={"polygon_coordinates": [[10.0, 20.0], [15.0, 20.0]]},
    )
    assert res_bad_poly.status_code == 400
