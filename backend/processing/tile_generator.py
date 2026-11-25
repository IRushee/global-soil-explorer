"""Tile generator for dynamically rendering soil properties as Mapbox Vector Tiles."""

from __future__ import annotations

import array
import math
import os
import re
import sqlite3
import sys
import threading
from collections import defaultdict
from collections.abc import Callable
from pathlib import Path
from typing import Any

import mapbox_vector_tile  # type: ignore[import-untyped]
import shapely  # type: ignore[import-untyped]

from backend.spatial.compressed_raster import BILZReader

# Precomputed MVT extent constants
TILE_EXTENT = 4096
GRID_SIZE = 256
CELL_SIZE = TILE_EXTENT / GRID_SIZE
_VALID_HORIZONS = frozenset({"D1", "D2", "D3", "D4", "D5", "D6", "D7"})
_PROP_CACHE_MAPPING: tuple[tuple[str, str], ...] = (
    ("texture_class", "hwsd_texture"),
    ("ph", "hwsd_ph"),
    ("organic_carbon", "hwsd_oc"),
    ("bulk_density", "hwsd_bd"),
    ("coarse_fragments", "hwsd_coarse"),
    ("cec_soil", "hwsd_cec"),
    ("base_saturation", "hwsd_bs"),
    ("drainage_class", "hwsd_drainage"),
    ("wrb_group", "hwsd_wrb"),
)
_MVT_OPTIONS = {
    "extents": TILE_EXTENT,
    "y_coord_down": True,
    "check_winding_order": False,
}
_IS_LITTLE_ENDIAN = sys.byteorder == "little"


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


def _map_texture(val: Any) -> int | None:
    """Map USDA texture code to Sandy (1), Loamy (2), or Clayey (3)."""
    try:
        t_val = int(val)
        if t_val in (12, 13):
            return 1
        if t_val in (1, 2, 3, 8):
            return 3
        return 2
    except (ValueError, TypeError):
        return None


def _map_drainage(val: Any) -> int | None:
    """Map drainage class to Poorly (1), Moderately (2), Well (3)."""
    val_str = str(val).strip().upper()
    if val_str in ("1", "2", "3", "E", "SE", "W"):
        return 3
    if val_str in ("4", "5", "MW", "I"):
        return 2
    if val_str in ("6", "7", "P", "VP"):
        return 1
    return 3


def _map_wrb(val: Any) -> int | None:
    """Map WRB classification code to Luvisol (1), Cambisol (2), or Fluvisol (3)."""
    val_str = str(val).strip().upper()
    if val_str.startswith("LV"):
        return 1
    if val_str.startswith("CM"):
        return 2
    if val_str.startswith("FL"):
        return 3
    return 2


def _map_float(val: Any) -> float | None:
    """Parse numeric layer value to float, returning None if invalid."""
    if val is None:
        return None
    try:
        return float(val)
    except (ValueError, TypeError):
        return None


_LAYER_MAPPERS: dict[str, Callable[[Any], int | float | None]] = {
    "hwsd_texture": _map_texture,
    "hwsd_drainage": _map_drainage,
    "hwsd_wrb": _map_wrb,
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
            self.ncols = 43200
            self.nrows = 21600
            self.xdim = 0.00833333333333333
            self.ydim = 0.00833333333333333
            self.nodata = 65535
            self.min_lon = -180.0
            self.max_lat = 90.0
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
            "hwsd_drainage": "DRAINAGE",
            "hwsd_wrb": "WRB2",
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

    def load_layer_cache(self, layer_id: str, horizon: str = "D1") -> dict[int, Any]:
        """Query SQLite and build mapping unit cache for a layer and depth horizon."""
        cache: dict[int, Any] = {}
        col_name = self.columns.get(layer_id)
        if not col_name or not re.match(r"^[A-Za-z0-9_]+$", col_name):
            return cache

        horizon_upper = horizon.upper()
        target_horizon = (
            horizon_upper if horizon_upper in _VALID_HORIZONS else "D1"
        )
        mapper = _LAYER_MAPPERS.get(layer_id, _map_float)

        try:
            cursor = self._get_connection().cursor()
            cursor.execute(
                f'SELECT "HWSD2_SMU_ID", "{col_name}" FROM "HWSD2_LAYERS" '
                'WHERE "SEQUENCE" = 1 AND "LAYER" = ?',
                (target_horizon,),
            )
            for smu_id, val in cursor:
                if smu_id is None or val is None:
                    continue
                mapped = mapper(val)
                if mapped is not None:
                    cache[smu_id] = mapped
        except Exception:
            pass
        return cache

    def load_layer_caches(
        self, layer_ids: list[str] | tuple[str, ...], horizon: str = "D1"
    ) -> dict[str, dict[int, Any]]:
        """Batch-load multiple layer caches for a horizon in one SQLite table scan."""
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
        col_exprs = ", ".join(f'"{self.columns[lid]}"' for lid in valid_ids)
        mappers = [_LAYER_MAPPERS.get(lid, _map_float) for lid in valid_ids]
        target_dicts = [result[lid] for lid in valid_ids]

        try:
            cursor = self._get_connection().cursor()
            cursor.execute(
                f'SELECT "HWSD2_SMU_ID", {col_exprs} FROM "HWSD2_LAYERS" '
                'WHERE "SEQUENCE" = 1 AND "LAYER" = ?',
                (target_horizon,),
            )
            for row in cursor:
                smu_id = row[0]
                if smu_id is None:
                    continue
                for idx, val in enumerate(row[1:]):
                    if val is None:
                        continue
                    mapped = mappers[idx](val)
                    if mapped is not None:
                        target_dicts[idx][smu_id] = mapped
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
        rows: list[int],
        cols: list[int],
        col_min: int,
        row_width: int,
        row_buffers: dict[int, bytes | memoryview],
    ) -> dict[int, list[tuple[int, int, int, int]]]:
        """Build vertical-merged horizontal rectangles (j0, j1, x0, x1) per SMU_ID."""
        if not row_buffers:
            return {}

        row_spans: list[tuple[int, int, int]] = []
        prev_r = rows[0]
        j_start = 0
        for j in range(1, GRID_SIZE):
            r_idx = rows[j]
            if r_idx != prev_r:
                row_spans.append((prev_r, j_start, j - 1))
                prev_r = r_idx
                j_start = j
        row_spans.append((prev_r, j_start, GRID_SIZE - 1))

        col_deltas = [c - col_min for c in cols]
        min_buf_len = row_width * 2
        nodata = self.nodata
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
                if smu_id in (0, nodata):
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
                    smu_rects[current_smu], y0, y1, run_start, GRID_SIZE - 1
                )

        return smu_rects

    def _extract_smu_runs(
        self,
        rows: list[int],
        cols: list[int],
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

    def _compute_tile_grid(self, z: int, x: int, y: int) -> tuple[list[int], list[int]]:
        """Map tile pixel grid (256x256) to raster (cols, rows) indices."""
        scale = float(1 << z)
        x_step = (1.0 / scale) / GRID_SIZE
        y_step = x_step
        x_base = (x / scale) + 0.5 * x_step
        y_base = (y / scale) + 0.5 * y_step

        inv_xdim = 1.0 / self.xdim
        inv_ydim = 1.0 / self.ydim
        max_col = self.ncols - 1
        max_row = self.nrows - 1
        min_lon = self.min_lon
        max_lat = self.max_lat

        cols = [
            max(
                0,
                min(
                    max_col,
                    int(((x_base + i * x_step) * 360.0 - 180.0 - min_lon) * inv_xdim),
                ),
            )
            for i in range(GRID_SIZE)
        ]
        rows = [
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
            for j in range(GRID_SIZE)
        ]
        return cols, rows

    @staticmethod
    def _build_tile_features(
        smu_rects: dict[int, list[tuple[int, int, int, int]]],
        caches: dict[str, dict[int, Any]],
    ) -> list[dict[str, Any]]:
        """Construct smoothed, simplified Shapely features with active properties."""
        features: list[dict[str, Any]] = []
        smooth_radius = CELL_SIZE * 0.35
        simplify_tol = CELL_SIZE * 0.1
        active_caches = [
            (prop_name, cache)
            for prop_name, cache_key in _PROP_CACHE_MAPPING
            if (cache := caches.get(cache_key))
        ]

        geoms: list[Any] = []
        feature_meta: list[tuple[int, dict[str, Any]]] = []

        for smu_id, rects in smu_rects.items():
            if len(rects) == 1:
                y0, y1, rs, re = rects[0]
                geom = shapely.box(
                    rs * CELL_SIZE,
                    y0 * CELL_SIZE,
                    (re + 1) * CELL_SIZE,
                    (y1 + 1) * CELL_SIZE,
                )
            else:
                xmins = [r[2] * CELL_SIZE for r in rects]
                ymins = [r[0] * CELL_SIZE for r in rects]
                xmaxs = [(r[3] + 1) * CELL_SIZE for r in rects]
                ymaxs = [(r[1] + 1) * CELL_SIZE for r in rects]
                geom = shapely.union_all(shapely.box(xmins, ymins, xmaxs, ymaxs))

            if geom.is_empty:
                continue

            try:
                buffered = shapely.buffer(
                    shapely.buffer(geom, smooth_radius, quad_segs=3, join_style=1),
                    -smooth_radius,
                    quad_segs=3,
                    join_style=1,
                )
                if not buffered.is_empty:
                    geom = buffered
            except Exception:
                pass

            geom = shapely.simplify(geom, simplify_tol, preserve_topology=True)
            if geom.is_empty:
                continue

            props: dict[str, Any] = {"smu_id": smu_id}
            for prop_name, layer_cache in active_caches:
                val = layer_cache.get(smu_id)
                if val is not None:
                    props[prop_name] = val

            geoms.append(geom)
            feature_meta.append((smu_id, props))

        if not geoms:
            return features

        # Snap to integer tile grid and enforce MVT winding order in C (GEOS)
        # so mapbox_vector_tile can skip per-ring Python Polygon/orient passes.
        oriented_geoms = shapely.orient_polygons(
            shapely.set_precision(geoms, 1.0), exterior_cw=False
        )
        for (smu_id, props), geom in zip(feature_meta, oriented_geoms):
            if not geom.is_empty:
                features.append(
                    {
                        "geometry": geom,
                        "properties": props,
                        "id": smu_id,
                    }
                )
        return features

    def generate_tile(
        self, z: int, x: int, y: int, caches: dict[str, dict[int, Any]]
    ) -> bytes:
        """Render a soil property MVT for z/x/y with exact Web Mercator alignment."""
        cols, rows = self._compute_tile_grid(z, x, y)
        unique_rows = sorted(set(rows))
        col_min, col_max = cols[0], cols[-1]
        if col_min > col_max:
            col_min, col_max = min(cols), max(cols)
        row_width = col_max - col_min + 1
        row_buffers = self._read_tile_rows(unique_rows, col_min, row_width)

        smu_rects = self._extract_smu_rects(rows, cols, col_min, row_width, row_buffers)
        features = (
            self._build_tile_features(smu_rects, caches) if smu_rects else []
        )

        tile_data = mapbox_vector_tile.encode(
            {"name": "soil", "features": features},
            default_options=_MVT_OPTIONS,
        )
        return tile_data  # type: ignore[no-any-return]
