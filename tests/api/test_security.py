"""Unit tests for API security controls, headers, CORS, and sanitization."""

import sqlite3
import struct
from collections.abc import Generator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.api.app import create_app
from backend.repository.sqlite_repository import _validate_sql_identifier
from backend.spatial.compressed_raster import build_bilz_from_raster


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Generator[TestClient, None, None]:
    """Provide a FastAPI TestClient backed by a tiny self-contained .bilz + DB."""
    hdr_path = tmp_path / "test.hdr"
    hdr_path.write_text(
        "ncols 4\nnrows 4\nnbits 16\nnodata 65535\n"
        "ulxmap -135.0\nulymap 67.5\nxdim 90.0\nydim 45.0\n"
    )
    raw_bil = tmp_path / "test.bil"
    raw_bil.write_bytes(struct.pack("<H", 65535) * 16)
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
    conn.commit()
    conn.close()

    monkeypatch.setenv("HWSD_BIL_PATH", str(bilz_path))
    monkeypatch.setenv("HWSD_HDR_PATH", str(hdr_path))
    monkeypatch.setenv("HWSD_DB_PATH", str(db_path))

    app = create_app()
    with TestClient(app) as c:
        yield c


def test_security_headers_present(client: TestClient) -> None:
    """Verify standard security headers are injected into response."""
    response = client.get("/v1/health")
    assert response.status_code == 200
    assert response.headers.get("X-Content-Type-Options") == "nosniff"
    assert response.headers.get("X-Frame-Options") == "DENY"
    assert response.headers.get("X-XSS-Protection") == "1; mode=block"
    assert response.headers.get("Referrer-Policy") == "strict-origin-when-cross-origin"
    assert (
        response.headers.get("Permissions-Policy")
        == "camera=(), microphone=(), geolocation=()"
    )


def test_cors_headers(client: TestClient) -> None:
    """Verify CORS preflight headers respond safely without credentials."""
    response = client.options(
        "/v1/health",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert response.status_code == 200
    assert response.headers.get("access-control-allow-origin") == "http://localhost:5173"
    assert response.headers.get("access-control-allow-credentials") != "true"


def test_sql_identifier_validation() -> None:
    """Verify SQL identifier validator allows valid names and rejects dangerous input."""
    assert _validate_sql_identifier("HWSD2_SMU") == "HWSD2_SMU"
    assert _validate_sql_identifier("D_WRB4") == "D_WRB4"

    with pytest.raises(ValueError, match="Invalid SQL identifier"):
        _validate_sql_identifier("HWSD2_SMU; DROP TABLE users; --")

    with pytest.raises(ValueError, match="Invalid SQL identifier"):
        _validate_sql_identifier("HWSD2_SMU UNION SELECT 1")
