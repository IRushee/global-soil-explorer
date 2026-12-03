"""Tile generator for dynamically rendering soil properties as Mapbox Vector Tiles."""

from __future__ import annotations

import array
import hashlib
import math
import os
import re
import sqlite3
import sys
import threading
from collections import defaultdict
from collections.abc import Callable, Sequence
from functools import lru_cache
from pathlib import Path
from typing import Any

import mapbox_vector_tile  # type: ignore[import-untyped]
import shapely  # type: ignore[import-untyped]

from backend.spatial.compressed_raster import BILZReader, parse_hdr_file

# Precomputed MVT extent constants
TILE_EXTENT = 4096
GRID_SIZE = 256
CELL_SIZE = TILE_EXTENT / GRID_SIZE
_VALID_HORIZONS = frozenset({"D1", "D2", "D3", "D4", "D5", "D6", "D7"})
_NON_SOIL_WRB2 = frozenset({"WR", "GG", "ND", "IS"})
_NON_SOIL_FAO90 = frozenset({"RK", "DS", "ST", "UR", "FP", "HD"})
_NON_SOIL_FILTERED_LAYERS = frozenset({"hwsd_awc", "hwsd_root_depth", "hwsd_share"})
_PROP_CACHE_MAPPING: tuple[tuple[str, str], ...] = (
    ("texture_class", "hwsd_texture"),
    ("usda_texture", "hwsd_texture_usda"),
    ("ph", "hwsd_ph"),
    ("organic_carbon", "hwsd_oc"),
    ("bulk_density", "hwsd_bd"),
    ("coarse_fragments", "hwsd_coarse"),
    ("cec_soil", "hwsd_cec"),
    ("base_saturation", "hwsd_bs"),
    ("drainage_class", "hwsd_drainage"),
    ("wrb_group", "hwsd_wrb"),
    ("sand_pct", "hwsd_sand"),
    ("silt_pct", "hwsd_silt"),
    ("clay_pct", "hwsd_clay"),
    ("awc_mm", "hwsd_awc"),
    ("total_n", "hwsd_total_n"),
    ("elec_cond", "hwsd_ec"),
    ("caco3_pct", "hwsd_caco3"),
    ("gypsum_pct", "hwsd_gypsum"),
    ("esp_pct", "hwsd_esp"),
    ("root_depth_class", "hwsd_root_depth"),
    ("koppen_class", "hwsd_koppen"),
    ("share_pct", "hwsd_share"),
    ("mask_code", "hwsd_mask"),
)
_PROFILE_LEVEL_LAYERS = frozenset({"hwsd_awc", "hwsd_root_depth", "hwsd_share"})
_SMU_TABLE_LAYERS = frozenset({"hwsd_koppen"})
_MVT_OPTIONS = {
    "extents": TILE_EXTENT,
    "y_coord_down": True,
    "check_winding_order": False,
}
_EMPTY_TILE_BYTES: bytes = mapbox_vector_tile.encode(
    {"name": "soil", "features": []},
    default_options=_MVT_OPTIONS,
)
_EMPTY_TILE_ETAG: str = f'"v2_{hashlib.md5(_EMPTY_TILE_BYTES).hexdigest()}"'
_IS_LITTLE_ENDIAN = sys.byteorder == "little"
_GRID_PROJECTION_CACHE_SIZE = 4096


_LOW_ZOOM_64_MAX = 0
_MID_ZOOM_128_MAX = 4
_STENCIL_MIN_LAND_VOTES = 3


def _vote_stencil_row(
    pm_row: Any,
    p0_row: Any,
    pp_row: Any,
    rel_cols: list[tuple[int, int, int]],
    nodata_vals: tuple[int, int],
) -> list[int | None]:
    """Compute modal non-nodata SMU per cell over a 3x3 overview raster stencil."""
    row_vals: list[int | None] = [None] * len(rel_cols)
    for i, (dm, d0, dp) in enumerate(rel_cols):
        c_val = p0_row[d0]
        samples = (
            pm_row[dm], pm_row[d0], pm_row[dp],
            p0_row[dm], c_val, p0_row[dp],
            pp_row[dm], pp_row[d0], pp_row[dp],
        )
        if all(s == c_val for s in samples):
            row_vals[i] = None if c_val in nodata_vals else c_val
            continue

        counts: dict[int, int] = {}
        land_hits = 0
        for s in samples:
            if s not in nodata_vals:
                land_hits += 1
                counts[s] = counts.get(s, 0) + 1
        if land_hits < _STENCIL_MIN_LAND_VOTES or not counts:
            row_vals[i] = None
        else:
            row_vals[i] = max(
                counts, key=lambda k: (counts[k], 1 if k == c_val else 0)
            )
    return row_vals


def _tile_grid_size(z: int) -> int:
    """Select integer-divisor sampling resolution per zoom for consistent tiles."""
    if z <= _LOW_ZOOM_64_MAX:
        return 64
    if z <= _MID_ZOOM_128_MAX:
        return 128
    return GRID_SIZE


@lru_cache(maxsize=_GRID_PROJECTION_CACHE_SIZE)
def _project_tile_cols(  # noqa: PLR0913
    z: int,
    x: int,
    ncols: int,
    min_lon: float,
    xdim: float,
    grid_size: int = GRID_SIZE,
) -> tuple[int, ...]:
    """Project tile pixel columns for (z, x) to raster column indices."""
    scale = float(1 << z)
    x_step = (1.0 / scale) / grid_size
    x_base = (x / scale) + 0.5 * x_step
    inv_xdim = 1.0 / xdim
    max_col = ncols - 1
    return tuple(
        max(
            0,
            min(
                max_col,
                int(((x_base + i * x_step) * 360.0 - 180.0 - min_lon) * inv_xdim),
            ),
        )
        for i in range(grid_size)
    )


@lru_cache(maxsize=_GRID_PROJECTION_CACHE_SIZE)
def _project_tile_rows(  # noqa: PLR0913
    z: int,
    y: int,
    nrows: int,
    max_lat: float,
    ydim: float,
    grid_size: int = GRID_SIZE,
) -> tuple[int, ...]:
    """Project tile pixel rows for (z, y) to Web Mercator raster row indices."""
    scale = float(1 << z)
    y_step = (1.0 / scale) / grid_size
    y_base = (y / scale) + 0.5 * y_step
    inv_ydim = 1.0 / ydim
    max_row = nrows - 1
    return tuple(
        max(
            0,
            min(
                max_row,
                int(
                    (
                        max_lat
                        - math.degrees(
                            math.atan(
                                math.sinh(
                                    math.pi * (1.0 - 2.0 * (y_base + j * y_step))
                                )
                            )
                        )
                    )
                    * inv_ydim
                ),
            ),
        )
        for j in range(grid_size)
    )


def _smooth_geoms_fallback(
    geoms: list[Any], smooth_radius: float
) -> list[Any]:
    """Per-geometry smoothing fallback if vectorized buffer raises an exception."""
    smoothed: list[Any] = []
    for geom in geoms:
        try:
            buffered = shapely.buffer(
                shapely.buffer(geom, smooth_radius, quad_segs=2, join_style=1),
                -smooth_radius,
                quad_segs=2,
                join_style=1,
            )
            smoothed.append(geom if buffered.is_empty else buffered)
        except Exception:
            smoothed.append(geom)
    return smoothed


def _process_multi_geoms(
    geoms: list[Any], cell_size: float = CELL_SIZE, smooth: bool = True
) -> Any:
    """Vectorized smooth, simplify, snap-to-grid, and MVT orient in C (GEOS)."""
    if smooth:
        smooth_radius = cell_size * 0.35
        simplify_tol = cell_size * 0.1
        try:
            buffered = shapely.buffer(
                shapely.buffer(geoms, smooth_radius, quad_segs=2, join_style=1),
                -smooth_radius,
                quad_segs=2,
                join_style=1,
            )
            smoothed: Any = [
                orig if b.is_empty else b for orig, b in zip(geoms, buffered)
            ]
        except Exception:
            smoothed = _smooth_geoms_fallback(geoms, smooth_radius)

        simplified = shapely.simplify(smoothed, simplify_tol, preserve_topology=True)
    else:
        simplified = geoms

    # Snap to integer tile grid and enforce MVT winding order in C (GEOS)
    # so mapbox_vector_tile can skip per-ring Python Polygon/orient passes.
    return shapely.orient_polygons(
        shapely.set_precision(simplified, 1.0), exterior_cw=False
    )


def _append_merged_rect(
    rects: list[tuple[int, int, int, int]],
    y0: int,
    y1: int,
    rs: int,
    re: int,
) -> None:
    """Append rectangle, merging vertically if it continues the previous row span."""
    if rects:
        py0, py1, prs, pre = rects[-1]
        if py1 + 1 == y0 and prs == rs and pre == re:
            rects[-1] = (py0, y1, rs, re)
            return
    rects.append((y0, y1, rs, re))


def _decode_uint16_row(buf: bytes | memoryview) -> memoryview | array.array[int]:
    """Decode a little-endian uint16 row buffer without per-pixel Python calls."""
    if _IS_LITTLE_ENDIAN:
        return memoryview(buf).cast("H")
    arr = array.array("H")
    arr.frombytes(buf)
    arr.byteswap()
    return arr


_DRAINAGE_MAP: dict[str, int] = {
    "1": 1,
    "E": 1,
    "2": 2,
    "SE": 2,
    "3": 3,
    "W": 3,
    "4": 4,
    "MW": 4,
    "5": 5,
    "I": 5,
    "6": 6,
    "P": 6,
    "7": 7,
    "VP": 7,
}

_WRB_MAP: dict[str, int] = {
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

_KOPPEN_MAP: dict[str, int] = {"A": 1, "B": 2, "C": 3, "D": 4, "E": 5}


def _parse_int_range(val: Any, min_val: int, max_val: int) -> int | None:
    """Parse exact integer within [min_val, max_val], returning None otherwise."""
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, float):
        if not val.is_integer():
            return None
        i_val = int(val)
    else:
        try:
            i_val = int(val)
        except (ValueError, TypeError):
            return None
    return i_val if min_val <= i_val <= max_val else None


def _map_texture(val: Any) -> int | None:
    """Map USDA texture code (1..13) to Sandy (1), Loamy (2), or Clayey (3)."""
    t_val = _parse_int_range(val, 1, 13)
    if t_val is None:
        return None
    if t_val in (12, 13):
        return 1
    if t_val in (1, 2, 3, 8):
        return 3
    return 2


def _map_texture_usda(val: Any) -> int | None:
    """Map USDA texture code to exact integer 1..13, returning None if invalid."""
    return _parse_int_range(val, 1, 13)


def _map_root_depth(val: Any) -> int | None:
    """Map HWSD root depth class to exact integer 1..4, returning None if invalid."""
    return _parse_int_range(val, 1, 4)


def _map_drainage(val: Any) -> int | None:
    """Map D_DRAINAGE class code or symbol to integer 1..7, else None."""
    if val is None:
        return None
    return _DRAINAGE_MAP.get(str(val).strip().upper())


def _map_wrb(val: Any) -> int | None:
    """Map WRB2 classification prefix/symbol to WRB_Class ID, excluding WR/ND."""
    if val is None:
        return None
    return _WRB_MAP.get(str(val).strip().upper()[:2])


def _map_koppen(val: Any) -> int | None:
    """Map Koppen-Geiger climate symbol (A..E) to integer 1..5, else None."""
    if val is None:
        return None
    val_str = str(val).strip().upper()
    if not val_str:
        return None
    return _KOPPEN_MAP.get(val_str[0])


def _map_float(val: Any) -> float | None:
    """Parse non-negative finite float layer value, returning None if invalid."""
    if val is None or isinstance(val, bool):
        return None
    try:
        parsed = float(val)
    except (ValueError, TypeError):
        return None
    if not math.isfinite(parsed) or parsed < 0.0:
        return None
    return parsed


def _classify_mask_code(  # noqa: PLR0913
    wrb2_raw: Any,
    fao90_raw: Any,
    wrb4_raw: Any,
    ph_raw: Any,
    has_ph_col: bool,
    horizon: str,
) -> int | None:
    """Return mask code (1..6) for non-soil/bedrock horizons, or None for valid soil."""
    wrb2 = str(wrb2_raw).strip().upper() if wrb2_raw is not None else ""
    fao90 = str(fao90_raw).strip().upper() if fao90_raw is not None else ""
    wrb4_upper = str(wrb4_raw).strip().upper() if wrb4_raw is not None else ""
    ph_valid = (not has_ph_col) or (_map_float(ph_raw) is not None)

    code: int | None
    if (
        wrb2 not in _NON_SOIL_WRB2
        and fao90 not in _NON_SOIL_FAO90
        and ph_valid
    ):
        code = None
    elif fao90 == "RK" or wrb4_upper.startswith("LPNT"):
        code = 2
    elif fao90 == "DS":
        code = 3
    elif wrb2 == "WR" or fao90 == "ST":
        code = 4
    elif wrb2 == "GG":
        code = 5
    elif wrb2 in ("ND", "IS") or fao90 in ("UR", "FP", "HD"):
        code = 6
    elif horizon != "D1":
        code = 1
    else:
        code = 6
    return code


def _is_non_soil_row(
    row: tuple[Any, ...],
    wrb2_idx: int | None,
    fao90_idx: int | None,
    ph_idx: int | None,
) -> bool:
    """Return True if a queried HWSD2_LAYERS row represents a non-soil unit."""
    if wrb2_idx is not None:
        raw_wrb2 = row[wrb2_idx]
        if raw_wrb2 is not None and str(raw_wrb2).strip().upper() in _NON_SOIL_WRB2:
            return True
    if fao90_idx is not None:
        raw_fao90 = row[fao90_idx]
        if raw_fao90 is not None and str(raw_fao90).strip().upper() in _NON_SOIL_FAO90:
            return True
    return ph_idx is not None and _map_float(row[ph_idx]) is None


_LAYER_MAPPERS: dict[str, Callable[[Any], int | float | None]] = {
    "hwsd_texture": _map_texture,
    "hwsd_texture_usda": _map_texture_usda,
    "hwsd_drainage": _map_drainage,
    "hwsd_wrb": _map_wrb,
    "hwsd_root_depth": _map_root_depth,
    "hwsd_koppen": _map_koppen,
}


class TileGenerator:
    """Generates map vector tiles from raw .bil or compressed .bilz and SQLite."""

    def __init__(self, bil_path: Path | str, db_path: Path | str) -> None:
        """Initialize the tile generator and parse metadata coordinates."""
        self.bil_path = Path(bil_path)
        self.db_path = Path(db_path)

        if not self.bil_path.exists():
            raise FileNotFoundError(f"BIL file not found: {self.bil_path}")
        if not self.db_path.exists():
            raise FileNotFoundError(f"Database not found: {self.db_path}")

        self._lock = threading.Lock()
        self._conn_lock = threading.Lock()
        self._local = threading.local()
        self._connections: list[sqlite3.Connection] = []
        self._bilz_reader: BILZReader | None = None
        self._bil_file: Any = None
        self._bil_fd: int | None = None

        if self.bil_path.suffix.lower() == ".bilz":
            reader = BILZReader(self.bil_path)
            self._bilz_reader = reader
            self.ncols = reader.ncols
            self.nrows = reader.nrows
            self.xdim = reader.xdim
            self.ydim = reader.ydim
            self.nodata = reader.nodata
            self.min_lon = reader.min_lon
            self.max_lat = reader.max_lat
        else:
            hdr_path = self.bil_path.with_suffix(".hdr")
            meta = parse_hdr_file(hdr_path) if hdr_path.exists() else {}
            self.ncols = int(meta.get("ncols", 43200))
            self.nrows = int(meta.get("nrows", 21600))
            self.xdim = float(meta.get("xdim", 0.00833333333333333))
            self.ydim = float(meta.get("ydim", 0.00833333333333333))
            self.nodata = int(meta.get("nodata", 65535))
            self.min_lon = (
                float(meta["ulxmap"]) - (self.xdim / 2.0)
                if "ulxmap" in meta
                else -180.0
            )
            self.max_lat = (
                float(meta["ulymap"]) + (self.ydim / 2.0)
                if "ulymap" in meta
                else 90.0
            )
            self._bil_file = open(self.bil_path, "rb")
            if hasattr(os, "pread"):
                try:
                    self._bil_fd = self._bil_file.fileno()
                except (AttributeError, OSError):
                    self._bil_fd = None

        # Mappings of property names to SQLite columns
        self.columns = {
            "hwsd_ph": "PH_WATER",
            "hwsd_oc": "ORG_CARBON",
            "hwsd_bd": "BULK",
            "hwsd_coarse": "COARSE",
            "hwsd_cec": "CEC_SOIL",
            "hwsd_bs": "BSAT",
            "hwsd_texture": "TEXTURE_USDA",
            "hwsd_texture_usda": "TEXTURE_USDA",
            "hwsd_drainage": "DRAINAGE",
            "hwsd_wrb": "WRB2",
            "hwsd_sand": "SAND",
            "hwsd_silt": "SILT",
            "hwsd_clay": "CLAY",
            "hwsd_awc": "AWC",
            "hwsd_total_n": "TOTAL_N",
            "hwsd_ec": "ELEC_COND",
            "hwsd_caco3": "TCARBON_EQ",
            "hwsd_gypsum": "GYPSUM",
            "hwsd_esp": "ESP",
            "hwsd_root_depth": "ROOT_DEPTH",
            "hwsd_koppen": "KOPPEN",
            "hwsd_share": "SHARE",
            "hwsd_mask": "WRB2",
        }

    def _get_connection(self) -> sqlite3.Connection:
        """Return a per-thread tuned read-only SQLite connection."""
        conn: sqlite3.Connection | None = getattr(self._local, "conn", None)
        if conn is None:
            uri = f"{self.db_path.resolve().as_uri()}?mode=ro"
            conn = sqlite3.connect(uri, uri=True, check_same_thread=False)
            conn.execute("PRAGMA temp_store = MEMORY;")
            conn.execute("PRAGMA cache_size = -16384;")
            conn.execute("PRAGMA mmap_size = 268435456;")
            self._local.conn = conn
            with self._conn_lock:
                self._connections.append(conn)
        return conn

    def close(self) -> None:
        """Close open raster handles and SQLite connections."""
        if self._bilz_reader is not None:
            self._bilz_reader.close()
        if self._bil_file is not None:
            with self._lock:
                if not self._bil_file.closed:
                    self._bil_file.close()
                self._bil_fd = None
        with self._conn_lock:
            for conn in self._connections:
                try:
                    conn.close()
                except Exception:
                    pass
            self._connections.clear()
        self._local = threading.local()

    def _get_table_columns(self, cursor: sqlite3.Cursor, table_name: str) -> set[str]:
        """Return existing column names for a SQLite table, or empty set if absent."""
        try:
            cursor.execute(f'PRAGMA table_info("{table_name}")')
            return {row[1] for row in cursor.fetchall()}
        except Exception:
            return set()

    def _query_layer_group(
        self,
        cursor: sqlite3.Cursor,
        layer_ids: list[str],
        result: dict[str, dict[int, Any]],
        horizon: str | None = None,
    ) -> None:
        """Query existing columns from HWSD2_SMU or HWSD2_LAYERS into result."""
        table_name = "HWSD2_SMU" if horizon is None else "HWSD2_LAYERS"
        available = self._get_table_columns(cursor, table_name)
        present_ids = [lid for lid in layer_ids if self.columns[lid] in available]
        if not present_ids:
            return

        col_exprs = ", ".join(f'"{self.columns[lid]}"' for lid in present_ids)
        mappers = [_LAYER_MAPPERS.get(lid, _map_float) for lid in present_ids]
        target_dicts = [result[lid] for lid in present_ids]
        is_filtered = [lid in _NON_SOIL_FILTERED_LAYERS for lid in present_ids]
        extra_cols: list[str] = []
        if horizon is not None and any(is_filtered):
            extra_cols = [c for c in ("WRB2", "FAO90", "PH_WATER") if c in available]
            if extra_cols:
                extra_sql = ", ".join(f'"{c}"' for c in extra_cols)
                col_exprs = f"{col_exprs}, {extra_sql}"

        if horizon is None:
            cursor.execute(f'SELECT "HWSD2_SMU_ID", {col_exprs} FROM "HWSD2_SMU"')
        else:
            cursor.execute(
                f'SELECT "HWSD2_SMU_ID", {col_exprs} FROM "HWSD2_LAYERS" '
                'WHERE "SEQUENCE" = 1 AND "LAYER" = ?',
                (horizon,),
            )

        n_present = len(present_ids)
        wrb2_idx = (
            n_present + 1 + extra_cols.index("WRB2") if "WRB2" in extra_cols else None
        )
        fao90_idx = (
            n_present + 1 + extra_cols.index("FAO90") if "FAO90" in extra_cols else None
        )
        ph_idx = (
            n_present + 1 + extra_cols.index("PH_WATER")
            if "PH_WATER" in extra_cols
            else None
        )

        for row in cursor:
            smu_id = row[0]
            if smu_id is None:
                continue
            row_non_soil = bool(extra_cols) and _is_non_soil_row(
                row, wrb2_idx, fao90_idx, ph_idx
            )

            for idx, val in enumerate(row[1 : 1 + n_present]):
                if val is None or (row_non_soil and is_filtered[idx]):
                    continue
                mapped = mappers[idx](val)
                if mapped is not None:
                    target_dicts[idx][smu_id] = mapped

    def _load_mask_cache(
        self, cursor: sqlite3.Cursor, horizon: str
    ) -> dict[int, int]:
        """Compute HWSD mask codes (1..6) for non-soil or bedrock horizons."""
        available = self._get_table_columns(cursor, "HWSD2_LAYERS")
        if "HWSD2_SMU_ID" not in available:
            return {}
        select_cols = [
            c for c in ("WRB2", "FAO90", "WRB4", "PH_WATER") if c in available
        ]
        if not select_cols:
            return {}

        col_exprs = ", ".join(f'"{c}"' for c in select_cols)
        cursor.execute(
            f'SELECT "HWSD2_SMU_ID", {col_exprs} FROM "HWSD2_LAYERS" '
            'WHERE "SEQUENCE" = 1 AND "LAYER" = ?',
            (horizon,),
        )
        col_pos = {c: idx + 1 for idx, c in enumerate(select_cols)}
        wrb2_pos = col_pos.get("WRB2")
        fao90_pos = col_pos.get("FAO90")
        wrb4_pos = col_pos.get("WRB4")
        ph_pos = col_pos.get("PH_WATER")

        mask_cache: dict[int, int] = {}
        for row in cursor:
            smu_id = row[0]
            if smu_id is None:
                continue
            code = _classify_mask_code(
                wrb2_raw=row[wrb2_pos] if wrb2_pos is not None else None,
                fao90_raw=row[fao90_pos] if fao90_pos is not None else None,
                wrb4_raw=row[wrb4_pos] if wrb4_pos is not None else None,
                ph_raw=row[ph_pos] if ph_pos is not None else None,
                has_ph_col=ph_pos is not None,
                horizon=horizon,
            )
            if code is not None:
                mask_cache[smu_id] = code
        return mask_cache

    def load_layer_cache(self, layer_id: str, horizon: str = "D1") -> dict[int, Any]:
        """Query SQLite and build mapping unit cache for a layer and depth horizon."""
        return self.load_layer_caches([layer_id], horizon).get(layer_id, {})

    def load_layer_caches(
        self, layer_ids: list[str] | tuple[str, ...], horizon: str = "D1"
    ) -> dict[str, dict[int, Any]]:
        """Batch-load multiple layer caches for a horizon, grouped by source table."""
        valid_ids = [
            lid
            for lid in layer_ids
            if (col := self.columns.get(lid)) and re.match(r"^[A-Za-z0-9_]+$", col)
        ]
        result: dict[str, dict[int, Any]] = {lid: {} for lid in valid_ids}
        if not valid_ids:
            return result

        horizon_upper = horizon.upper()
        target_horizon = (
            horizon_upper if horizon_upper in _VALID_HORIZONS else "D1"
        )
        has_mask = "hwsd_mask" in valid_ids
        standard_ids = [lid for lid in valid_ids if lid != "hwsd_mask"]
        smu_ids = [lid for lid in standard_ids if lid in _SMU_TABLE_LAYERS]
        d1_ids = [
            lid
            for lid in standard_ids
            if lid in _PROFILE_LEVEL_LAYERS
            or (lid not in _SMU_TABLE_LAYERS and target_horizon == "D1")
        ]
        horizon_ids = (
            []
            if target_horizon == "D1"
            else [
                lid
                for lid in standard_ids
                if lid not in _SMU_TABLE_LAYERS and lid not in _PROFILE_LEVEL_LAYERS
            ]
        )

        try:
            cursor = self._get_connection().cursor()
            if smu_ids:
                self._query_layer_group(cursor, smu_ids, result, horizon=None)
            if d1_ids:
                self._query_layer_group(cursor, d1_ids, result, horizon="D1")
            if horizon_ids:
                self._query_layer_group(
                    cursor, horizon_ids, result, horizon=target_horizon
                )
            if has_mask:
                result["hwsd_mask"] = self._load_mask_cache(cursor, target_horizon)
        except Exception:
            pass
        return result

    def _read_tile_rows(
        self, unique_rows: list[int], col_min: int, row_width: int
    ) -> dict[int, bytes | memoryview]:
        """Read required row slices from either .bilz or raw .bil."""
        row_buffers: dict[int, bytes | memoryview] = {}
        if self._bilz_reader is not None:
            start = col_min * 2
            end = (col_min + row_width) * 2
            get_row = self._bilz_reader.get_row
            for r in unique_rows:
                full_row = get_row(r)
                if full_row is not None:
                    row_buffers[r] = memoryview(full_row)[start:end]
            return row_buffers

        read_len = row_width * 2
        if self._bil_fd is not None:
            fd = self._bil_fd
            ncols = self.ncols
            for r in unique_rows:
                offset = (r * ncols + col_min) * 2
                row_buffers[r] = os.pread(fd, read_len, offset)
            return row_buffers

        with self._lock:
            for r in unique_rows:
                offset = (r * self.ncols + col_min) * 2
                self._bil_file.seek(offset)
                row_buffers[r] = self._bil_file.read(read_len)
        return row_buffers

    def _extract_smu_rects(
        self,
        rows: Sequence[int],
        cols: Sequence[int],
        col_min: int,
        row_width: int,
        row_buffers: dict[int, bytes | memoryview],
    ) -> dict[int, list[tuple[int, int, int, int]]]:
        """Build vertical-merged horizontal rectangles (j0, j1, x0, x1) per SMU_ID."""
        if not row_buffers:
            return {}

        row_spans: list[tuple[int, int, int]] = []
        n_rows = len(rows)
        n_cols = len(cols)
        prev_r = rows[0]
        j_start = 0
        for j in range(1, n_rows):
            r_idx = rows[j]
            if r_idx != prev_r:
                row_spans.append((prev_r, j_start, j - 1))
                prev_r = r_idx
                j_start = j
        row_spans.append((prev_r, j_start, n_rows - 1))

        col_deltas = [c - col_min for c in cols]
        min_buf_len = row_width * 2
        nodata_vals = (0, self.nodata)
        smu_rects: dict[int, list[tuple[int, int, int, int]]] = defaultdict(list)

        for r_idx, y0, y1 in row_spans:
            buf = row_buffers.get(r_idx)
            if not buf or len(buf) < min_buf_len:
                continue
            pixels = _decode_uint16_row(buf)
            current_smu: int | None = None
            run_start = -1

            for i, delta in enumerate(col_deltas):
                smu_id: int | None = pixels[delta]
                if smu_id in nodata_vals:
                    smu_id = None

                if smu_id != current_smu:
                    if current_smu is not None and run_start >= 0:
                        _append_merged_rect(
                            smu_rects[current_smu], y0, y1, run_start, i - 1
                        )
                    current_smu = smu_id
                    run_start = i

            if current_smu is not None and run_start >= 0:
                _append_merged_rect(
                    smu_rects[current_smu], y0, y1, run_start, n_cols - 1
                )

        return smu_rects

    def _extract_smu_runs(
        self,
        rows: Sequence[int],
        cols: Sequence[int],
        col_min: int,
        row_width: int,
        row_buffers: dict[int, bytes | memoryview],
    ) -> dict[int, list[tuple[int, int, int]]]:
        """Build compressed horizontal row runs for each SMU_ID."""
        rects = self._extract_smu_rects(rows, cols, col_min, row_width, row_buffers)
        return {
            smu_id: [
                (j, rs, re)
                for y0, y1, rs, re in smu_rect_list
                for j in range(y0, y1 + 1)
            ]
            for smu_id, smu_rect_list in rects.items()
        }

    def _compute_tile_grid_cached(
        self, z: int, x: int, y: int
    ) -> tuple[tuple[int, ...], tuple[int, ...]]:
        """Return cached (cols, rows) raster index projections for tile (z, x, y)."""
        grid_size = _tile_grid_size(z)
        cols = _project_tile_cols(z, x, self.ncols, self.min_lon, self.xdim, grid_size)
        rows = _project_tile_rows(z, y, self.nrows, self.max_lat, self.ydim, grid_size)
        return cols, rows

    def _compute_tile_grid(self, z: int, x: int, y: int) -> tuple[list[int], list[int]]:
        """Map tile pixel grid (256x256) to raster (cols, rows) indices."""
        cols, rows = self._compute_tile_grid_cached(z, x, y)
        return list(cols), list(rows)

    @staticmethod
    def _build_tile_features(
        smu_rects: dict[int, list[tuple[int, int, int, int]]],
        caches: dict[str, dict[int, Any]],
        cell_size: float = CELL_SIZE,
        smooth: bool = True,
    ) -> list[dict[str, Any]]:
        """Construct Shapely features (smoothed on z >= 4) with active properties."""
        if not smu_rects:
            return []

        active_caches = [
            (prop_name, cache)
            for prop_name, cache_key in _PROP_CACHE_MAPPING
            if (cache := caches.get(cache_key)) is not None
        ]

        single_xmins: list[float] = []
        single_ymins: list[float] = []
        single_xmaxs: list[float] = []
        single_ymaxs: list[float] = []
        single_ids: list[int] = []

        multi_xmins: list[float] = []
        multi_ymins: list[float] = []
        multi_xmaxs: list[float] = []
        multi_ymaxs: list[float] = []
        multi_slices: list[tuple[int, int]] = []
        multi_ids: list[int] = []

        rect_idx = 0
        for smu_id, rects in smu_rects.items():
            if active_caches and not any(
                layer_cache.get(smu_id) is not None for _, layer_cache in active_caches
            ):
                continue
            if len(rects) == 1:
                y0, y1, rs, re = rects[0]
                single_xmins.append(rs * cell_size)
                single_ymins.append(y0 * cell_size)
                single_xmaxs.append((re + 1) * cell_size)
                single_ymaxs.append((y1 + 1) * cell_size)
                single_ids.append(smu_id)
            else:
                start = rect_idx
                for y0, y1, rs, re in rects:
                    multi_xmins.append(rs * cell_size)
                    multi_ymins.append(y0 * cell_size)
                    multi_xmaxs.append((re + 1) * cell_size)
                    multi_ymaxs.append((y1 + 1) * cell_size)
                rect_idx += len(rects)
                multi_slices.append((start, rect_idx))
                multi_ids.append(smu_id)

        def _make_feature(smu_id: int, geom: Any) -> dict[str, Any]:
            props: dict[str, Any] = {"smu_id": smu_id}
            for prop_name, layer_cache in active_caches:
                val = layer_cache.get(smu_id)
                if val is not None:
                    props[prop_name] = val
            return {"geometry": geom, "properties": props, "id": smu_id}

        features: list[dict[str, Any]] = []

        # Single-rect SMUs are already exact integer-aligned CCW boxes.
        if single_ids:
            single_boxes = shapely.box(
                single_xmins, single_ymins, single_xmaxs, single_ymaxs
            )
            features.extend(
                _make_feature(smu_id, geom)
                for smu_id, geom in zip(single_ids, single_boxes)
                if not geom.is_empty
            )

        if multi_ids:
            all_boxes = shapely.box(
                multi_xmins, multi_ymins, multi_xmaxs, multi_ymaxs
            )
            non_empty = [
                (smu_id, geom)
                for smu_id, (start, end) in zip(multi_ids, multi_slices)
                if not (geom := shapely.union_all(all_boxes[start:end])).is_empty
            ]
            if non_empty:
                m_ids = [item[0] for item in non_empty]
                m_geoms = [item[1] for item in non_empty]
                features.extend(
                    _make_feature(smu_id, geom)
                    for smu_id, geom in zip(
                        m_ids,
                        _process_multi_geoms(
                            m_geoms, cell_size=cell_size, smooth=smooth
                        ),
                    )
                    if not geom.is_empty
                )

        return features

    def _extract_smu_rects_stencil(
        self,
        row_offsets: list[tuple[int, int, int]],
        rel_cols: list[tuple[int, int, int]],
        min_buf_len: int,
        row_buffers: dict[int, bytes | memoryview],
    ) -> dict[int, list[tuple[int, int, int, int]]]:
        """Extract merged SMU rectangles using 3x3 modal stencil per overview cell."""
        if not row_buffers:
            return {}

        n_cols = len(rel_cols)
        nodata_vals = (0, self.nodata)
        decoded = {
            r_idx: _decode_uint16_row(buf)
            for r_idx, buf in row_buffers.items()
            if buf and len(buf) >= min_buf_len
        }
        smu_rects: dict[int, list[tuple[int, int, int, int]]] = defaultdict(list)

        prev_r_triple: tuple[int, int, int] | None = None
        cached_row_vals: list[int | None] = []

        for j, r_triple in enumerate(row_offsets):
            rm, r0, rp = r_triple
            if r_triple == prev_r_triple:
                row_vals = cached_row_vals
            else:
                p0 = decoded.get(r0)
                if p0 is None:
                    row_vals = [None] * n_cols
                else:
                    pm = decoded.get(rm)
                    pp = decoded.get(rp)
                    row_vals = _vote_stencil_row(
                        pm if pm is not None else p0,
                        p0,
                        pp if pp is not None else p0,
                        rel_cols,
                        nodata_vals,
                    )
                prev_r_triple = r_triple
                cached_row_vals = row_vals

            current_smu: int | None = None
            run_start = -1
            for i, smu_id in enumerate(row_vals):
                if smu_id != current_smu:
                    if current_smu is not None and run_start >= 0:
                        _append_merged_rect(
                            smu_rects[current_smu], j, j, run_start, i - 1
                        )
                    current_smu = smu_id
                    run_start = i
            if current_smu is not None and run_start >= 0:
                _append_merged_rect(
                    smu_rects[current_smu], j, j, run_start, n_cols - 1
                )

        return smu_rects

    def _load_tile_smu_rects(
        self, z: int, x: int, y: int
    ) -> dict[int, list[tuple[int, int, int, int]]]:
        """Read raster rows for tile (z, x, y) and extract merged SMU rectangles."""
        cols, rows = self._compute_tile_grid_cached(z, x, y)
        n_rows = len(rows)
        n_cols = len(cols)
        use_stencil = (
            z <= _MID_ZOOM_128_MAX
            and self.nrows > n_rows * 2
            and self.ncols > n_cols * 2
        )
        if not use_stencil:
            unique_rows = sorted(set(rows))
            col_min, col_max = cols[0], cols[-1]
            if col_min > col_max:
                col_min, col_max = min(cols), max(cols)
            row_width = col_max - col_min + 1
            row_buffers = self._read_tile_rows(unique_rows, col_min, row_width)
            return self._extract_smu_rects(
                rows, cols, col_min, row_width, row_buffers
            )

        max_row = self.nrows - 1
        max_col = self.ncols - 1
        row_offsets: list[tuple[int, int, int]] = []
        unique_row_set: set[int] = set()
        for j, r0 in enumerate(rows):
            prev_r = rows[j - 1] if j > 0 else r0
            next_r = rows[j + 1] if j + 1 < n_rows else r0
            dr = max(1, (next_r - prev_r) // 4)
            rm = max(0, r0 - dr)
            rp = min(max_row, r0 + dr)
            row_offsets.append((rm, r0, rp))
            unique_row_set.update((rm, r0, rp))

        col_triples: list[tuple[int, int, int]] = []
        col_min = max_col
        col_max = 0
        for i, c0 in enumerate(cols):
            prev_c = cols[i - 1] if i > 0 else c0
            next_c = cols[i + 1] if i + 1 < n_cols else c0
            dc = max(1, (next_c - prev_c) // 4)
            cm = max(0, c0 - dc)
            cp = min(max_col, c0 + dc)
            col_triples.append((cm, c0, cp))
            col_min = min(col_min, cm)
            col_max = max(col_max, cp)

        row_width = col_max - col_min + 1
        rel_cols = [
            (cm - col_min, c0 - col_min, cp - col_min) for cm, c0, cp in col_triples
        ]
        row_buffers = self._read_tile_rows(sorted(unique_row_set), col_min, row_width)
        return self._extract_smu_rects_stencil(
            row_offsets, rel_cols, row_width * 2, row_buffers
        )

    def tile_has_land(self, z: int, x: int, y: int) -> bool:
        """Return True if the raster tile (z, x, y) contains at least one land SMU."""
        return bool(self._load_tile_smu_rects(z, x, y))

    def generate_tile(
        self, z: int, x: int, y: int, caches: dict[str, dict[int, Any]]
    ) -> bytes:
        """Render a soil property MVT for z/x/y with exact Web Mercator alignment."""
        smu_rects = self._load_tile_smu_rects(z, x, y)
        if not smu_rects:
            return _EMPTY_TILE_BYTES

        grid_size = _tile_grid_size(z)
        cell_size = TILE_EXTENT / grid_size
        # Keep uniform rectilinear grid polygons across zooms (no buffer cliff)
        features = self._build_tile_features(
            smu_rects, caches, cell_size=cell_size, smooth=False
        )
        if not features:
            return _EMPTY_TILE_BYTES

        tile_data = mapbox_vector_tile.encode(
            {"name": "soil", "features": features},
            default_options=_MVT_OPTIONS,
        )
        return tile_data  # type: ignore[no-any-return]
