"""Unit tests for compressed .bilz raster streaming, lookup parity, and tiles."""

import gzip
import sqlite3
import struct
import zipfile
from pathlib import Path

import mapbox_vector_tile  # type: ignore[import-untyped]
import pytest

from backend.domain import Coordinate
from backend.processing.extract import extract_archive
from backend.processing.shared.config import PreprocessingConfig
from backend.processing.tile_generator import (
    _EMPTY_TILE_BYTES,
    TileGenerator,
    _project_tile_cols,
    _project_tile_rows,
)
from backend.processing.validate import validate_hwsd_dataset
from backend.spatial.compressed_raster import build_bilz_from_raster
from backend.spatial.raster_lookup import BILRasterSpatialLookupService


def _write_sample_hdr(path: Path) -> None:
    path.write_text(
        "ncols 4\nnrows 4\nnbits 16\nnodata 65535\n"
        "ulxmap -135.0\nulymap 67.5\nxdim 90.0\nydim 45.0\n"
    )


def test_bilz_zip_streaming_and_lookup_parity(tmp_path: Path) -> None:
    """Stream .zip -> .bilz without inflating .bil and verify pixel parity."""
    hdr_path = tmp_path / "HWSD2.hdr"
    _write_sample_hdr(hdr_path)

    # Row 0: all nodata (stored as 0 bytes); Row 1: SMU 101 at col 1; Row 2/3: mixed
    pixels = [
        65535, 65535, 65535, 65535,
        65535, 101, 65535, 0,
        202, 202, 65535, 65535,
        0, 0, 0, 0,
    ]
    raw_bytes = struct.pack("<16H", *pixels)
    raw_bil = tmp_path / "HWSD2.bil"
    raw_bil.write_bytes(raw_bytes)

    zip_path = tmp_path / "HWSD2.zip"
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("HWSD2.bil", raw_bytes)

    bilz_path = build_bilz_from_raster(zip_path, hdr_path, tmp_path / "HWSD2.bilz")
    assert bilz_path.exists()

    raw_svc = BILRasterSpatialLookupService(raw_bil, hdr_path)
    bilz_svc = BILRasterSpatialLookupService(bilz_path, hdr_path)
    zip_svc = BILRasterSpatialLookupService(
        zip_path, hdr_path, cache_dir=tmp_path / "cache"
    )
    try:
        test_coords = [
            Coordinate(67.5, -135.0),
            Coordinate(22.5, -45.0),
            Coordinate(-22.5, -135.0),
            Coordinate(-67.5, 135.0),
        ]
        for c in test_coords:
            expected = raw_svc.resolve(c)
            assert bilz_svc.resolve(c) == expected
            assert zip_svc.resolve(c) == expected
    finally:
        raw_svc.close()
        bilz_svc.close()
        zip_svc.close()


def test_bilz_gz_streaming_and_extract_stage(tmp_path: Path) -> None:
    """Verify .bil.gz streaming and extract_archive do not inflate raw .bil."""
    raw_dir = tmp_path / "raw"
    out_dir = tmp_path / "out"
    raw_dir.mkdir()
    _write_sample_hdr(raw_dir / "hwsd.hdr")
    (raw_dir / "hwsd.prj").write_text("WGS84")
    (raw_dir / "hwsd.mdb").write_text("mdb")

    pixels = [65535] * 16
    pixels[5] = 303
    raw_bytes = struct.pack("<16H", *pixels)
    gz_path = raw_dir / "hwsd.bil.gz"
    with gzip.open(gz_path, "wb") as gf:
        gf.write(raw_bytes)

    extract_archive(PreprocessingConfig(raw_data_dir=raw_dir, output_dir=out_dir))

    # No uncompressed .bil was written to raw_dir or out_dir
    assert list(raw_dir.rglob("*.bil")) == []
    assert list(out_dir.rglob("*.bil")) == []
    bilz_file = out_dir / "hwsd.bilz"
    assert bilz_file.exists()

    val_res = validate_hwsd_dataset(raw_dir)
    assert val_res.is_valid

    svc = BILRasterSpatialLookupService(bilz_file, raw_dir / "hwsd.hdr")
    try:
        assert svc.resolve(Coordinate(22.5, -45.0)) == 303
        assert svc.resolve(Coordinate(67.5, -135.0)) is None
    finally:
        svc.close()


def test_tile_generator_from_bilz(tmp_path: Path) -> None:
    """Verify TileGenerator renders valid MVT bytes directly from .bilz."""
    hdr_path = tmp_path / "HWSD2.hdr"
    _write_sample_hdr(hdr_path)
    raw_bil = tmp_path / "HWSD2.bil"
    raw_bil.write_bytes(struct.pack("<16H", *([100] * 16)))
    bilz_path = build_bilz_from_raster(raw_bil, hdr_path, tmp_path / "HWSD2.bilz")

    db_path = tmp_path / "hwsd.db"
    conn = sqlite3.connect(str(db_path))
    conn.execute(
        'CREATE TABLE "HWSD2_LAYERS" ("ID" TEXT PRIMARY KEY, "HWSD2_SMU_ID" INTEGER, '
        '"SEQUENCE" INTEGER, "LAYER" TEXT, "PH_WATER" REAL)'
    )
    conn.execute('INSERT INTO "HWSD2_LAYERS" VALUES ("100_1_D1", 100, 1, "D1", 6.2)')
    conn.commit()
    conn.close()

    gen = TileGenerator(bilz_path, db_path)
    try:
        cache = gen.load_layer_cache("hwsd_ph", "D1")
        assert cache == {100: 6.2}
        batch_caches = gen.load_layer_caches(["hwsd_ph"], "D1")
        assert batch_caches == {"hwsd_ph": {100: 6.2}}
        mvt = gen.generate_tile(0, 0, 0, {"hwsd_ph": cache})
        assert isinstance(mvt, bytes)
        assert len(mvt) > 0
    finally:
        gen.close()


def test_tile_generator_vertical_rect_merge_and_decode(tmp_path: Path) -> None:
    """Verify vertical run merging and C-oriented MVT decoding produce valid geometry."""
    import mapbox_vector_tile  # type: ignore[import-untyped]

    hdr_path = tmp_path / "HWSD2.hdr"
    _write_sample_hdr(hdr_path)
    raw_bil = tmp_path / "HWSD2.bil"
    # Two horizontal/vertical blocks: SMU 100 in left half, SMU 200 in right half
    pixels = [100, 100, 200, 200] * 4
    raw_bil.write_bytes(struct.pack("<16H", *pixels))
    bilz_path = build_bilz_from_raster(raw_bil, hdr_path, tmp_path / "HWSD2.bilz")

    db_path = tmp_path / "hwsd.db"
    conn = sqlite3.connect(str(db_path))
    conn.execute(
        'CREATE TABLE "HWSD2_LAYERS" ("ID" TEXT PRIMARY KEY, "HWSD2_SMU_ID" INTEGER, '
        '"SEQUENCE" INTEGER, "LAYER" TEXT, "PH_WATER" REAL, "TEXTURE_USDA" INTEGER)'
    )
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("100_1_D1", 100, 1, "D1", 6.2, 12), '
        '("200_1_D1", 200, 1, "D1", 7.4, 3)'
    )
    conn.commit()
    conn.close()

    gen = TileGenerator(bilz_path, db_path)
    try:
        caches = gen.load_layer_caches(["hwsd_ph", "hwsd_texture"], "D1")
        assert caches["hwsd_ph"] == {100: 6.2, 200: 7.4}
        assert caches["hwsd_texture"] == {100: 1, 200: 3}
        mvt = gen.generate_tile(0, 0, 0, caches)
        decoded = mapbox_vector_tile.decode(mvt)
        features = {f["id"]: f for f in decoded["soil"]["features"]}
        assert set(features) == {100, 200}
        assert features[100]["properties"]["ph"] == 6.2
        assert features[200]["properties"]["texture_class"] == 3
    finally:
        gen.close()


def test_tile_generator_empty_ocean_fast_path(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verify all-nodata ocean tiles return _EMPTY_TILE_BYTES without MVT encoding."""
    hdr_path = tmp_path / "HWSD2.hdr"
    _write_sample_hdr(hdr_path)
    raw_bil = tmp_path / "HWSD2.bil"
    raw_bil.write_bytes(struct.pack("<16H", *([65535] * 16)))
    bilz_path = build_bilz_from_raster(raw_bil, hdr_path, tmp_path / "HWSD2.bilz")

    db_path = tmp_path / "hwsd.db"
    sqlite3.connect(str(db_path)).close()

    def _fail_encode(*args: object, **kwargs: object) -> bytes:
        raise AssertionError("mapbox_vector_tile.encode should not run for ocean tiles")

    monkeypatch.setattr(mapbox_vector_tile, "encode", _fail_encode)

    gen = TileGenerator(bilz_path, db_path)
    try:
        mvt = gen.generate_tile(2, 0, 0, {"hwsd_ph": {}})
        assert mvt is _EMPTY_TILE_BYTES
        decoded = mapbox_vector_tile.decode(mvt)
        assert decoded["soil"]["features"] == []
    finally:
        gen.close()


def test_tile_generator_grid_cache_and_mixed_single_multi_rects(tmp_path: Path) -> None:
    """Verify projection caching across tiles and valid single+multi-rect MVT output."""
    hdr_path = tmp_path / "HWSD2.hdr"
    _write_sample_hdr(hdr_path)
    raw_bil = tmp_path / "HWSD2.bil"
    # SMU 100 forms an L-shape (multi-rect), SMU 200 forms a single 2x2 block (single-rect)
    pixels = [
        100, 100, 200, 200,
        100, 65535, 200, 200,
        100, 65535, 65535, 65535,
        65535, 65535, 65535, 65535,
    ]
    raw_bil.write_bytes(struct.pack("<16H", *pixels))
    bilz_path = build_bilz_from_raster(raw_bil, hdr_path, tmp_path / "HWSD2.bilz")

    db_path = tmp_path / "hwsd.db"
    conn = sqlite3.connect(str(db_path))
    conn.execute(
        'CREATE TABLE "HWSD2_LAYERS" ("ID" TEXT PRIMARY KEY, "HWSD2_SMU_ID" INTEGER, '
        '"SEQUENCE" INTEGER, "LAYER" TEXT, "PH_WATER" REAL)'
    )
    conn.execute(
        'INSERT INTO "HWSD2_LAYERS" VALUES '
        '("100_1_D1", 100, 1, "D1", 5.5), '
        '("200_1_D1", 200, 1, "D1", 7.1)'
    )
    conn.commit()
    conn.close()

    _project_tile_cols.cache_clear()
    _project_tile_rows.cache_clear()

    gen = TileGenerator(bilz_path, db_path)
    try:
        cols_a, rows_a = gen._compute_tile_grid(2, 1, 1)
        cols_b, rows_b = gen._compute_tile_grid(2, 2, 1)
        cols_c, rows_c = gen._compute_tile_grid(2, 1, 2)
        assert rows_a == rows_b
        assert cols_a == cols_c
        assert rows_a != rows_c
        assert cols_a != cols_b
        assert _project_tile_rows.cache_info().hits >= 1
        assert _project_tile_cols.cache_info().hits >= 1

        cache = gen.load_layer_cache("hwsd_ph", "D1")
        mvt = gen.generate_tile(0, 0, 0, {"hwsd_ph": cache})
        decoded = mapbox_vector_tile.decode(mvt)
        features = {f["id"]: f for f in decoded["soil"]["features"]}
        assert set(features) == {100, 200}
        assert features[100]["properties"]["ph"] == 5.5
        assert features[200]["properties"]["ph"] == 7.1
    finally:
        gen.close()
