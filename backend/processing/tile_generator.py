"""Tile generator for dynamically rendering soil properties as Mapbox Vector Tiles."""

from __future__ import annotations

import math
import re
import sqlite3
import struct
import threading
from pathlib import Path
from typing import Any

import mapbox_vector_tile  # type: ignore[import-untyped]
import shapely  # type: ignore[import-untyped]

from backend.spatial.compressed_raster import BILZReader

# Precomputed MVT extent constants
TILE_EXTENT = 4096
GRID_SIZE = 256
CELL_SIZE = TILE_EXTENT / GRID_SIZE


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
        self._bilz_reader: BILZReader | None = None
        self._bil_file: Any = None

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

    def close(self) -> None:
        """Close open raster handles."""
        if self._bilz_reader is not None:
            self._bilz_reader.close()
        if self._bil_file is not None:
            with self._lock:
                if not self._bil_file.closed:
                    self._bil_file.close()

    def load_layer_cache(self, layer_id: str, horizon: str = "D1") -> dict[int, Any]:
        """Query SQLite and build mapping unit cache for a layer and depth horizon."""
        cache: dict[int, Any] = {}
        col_name = self.columns.get(layer_id)
        if not col_name or not re.match(r"^[A-Za-z0-9_]+$", col_name):
            return cache

        valid_horizons = {"D1", "D2", "D3", "D4", "D5", "D6", "D7"}
        target_horizon = horizon.upper() if horizon.upper() in valid_horizons else "D1"

        uri = f"{self.db_path.resolve().as_uri()}?mode=ro"
        conn = sqlite3.connect(uri, uri=True)
        cursor = conn.cursor()
        try:
            # Query dominant profile (SEQUENCE=1) for specified depth horizon
            cursor.execute(
                f'SELECT "HWSD2_SMU_ID", "{col_name}" FROM "HWSD2_LAYERS" '
                'WHERE "SEQUENCE" = 1 AND "LAYER" = ?',
                (target_horizon,),
            )
            for smu_id, val in cursor.fetchall():
                if smu_id is None or val is None:
                    continue

                mapped: int | float | None
                if layer_id == "hwsd_texture":
                    mapped = _map_texture(val)
                elif layer_id == "hwsd_drainage":
                    mapped = _map_drainage(val)
                elif layer_id == "hwsd_wrb":
                    mapped = _map_wrb(val)
                else:
                    try:
                        mapped = float(val)
                    except (ValueError, TypeError):
                        mapped = None

                if mapped is not None:
                    cache[smu_id] = mapped
        except Exception:
            pass
        finally:
            conn.close()
        return cache

    def _read_tile_rows(
        self, unique_rows: list[int], col_min: int, row_width: int
    ) -> dict[int, bytes]:
        """Read required row slices from either .bilz or raw .bil."""
        row_buffers: dict[int, bytes] = {}
        if self._bilz_reader is not None:
            start = col_min * 2
            end = (col_min + row_width) * 2
            for r in unique_rows:
                full_row = self._bilz_reader.get_row(r)
                if full_row is not None:
                    row_buffers[r] = full_row[start:end]
            return row_buffers

        with self._lock:
            for r in unique_rows:
                offset = (r * self.ncols + col_min) * 2
                self._bil_file.seek(offset)
                row_buffers[r] = self._bil_file.read(row_width * 2)
        return row_buffers

    def _extract_smu_runs(
        self,
        rows: list[int],
        cols: list[int],
        col_min: int,
        row_width: int,
        row_buffers: dict[int, bytes],
    ) -> dict[int, list[tuple[int, int, int]]]:
        """Build compressed horizontal row runs for each SMU_ID."""
        col_offsets = [(c - col_min) * 2 for c in cols]
        smu_runs: dict[int, list[tuple[int, int, int]]] = {}
        min_buf_len = row_width * 2

        for j in range(GRID_SIZE):
            buf = row_buffers.get(rows[j])
            if not buf or len(buf) < min_buf_len:
                continue
            current_smu: int | None = None
            run_start = -1
            for i, buf_offset in enumerate(col_offsets):
                smu_id: int | None = struct.unpack_from("<H", buf, buf_offset)[0]
                if smu_id in (0, self.nodata):
                    smu_id = None

                if smu_id != current_smu:
                    if current_smu is not None and run_start >= 0:
                        smu_runs.setdefault(current_smu, []).append(
                            (j, run_start, i - 1)
                        )
                    current_smu = smu_id
                    run_start = i

            if current_smu is not None and run_start >= 0:
                smu_runs.setdefault(current_smu, []).append(
                    (j, run_start, GRID_SIZE - 1)
                )
        return smu_runs

    def generate_tile(
        self, z: int, x: int, y: int, caches: dict[str, dict[int, Any]]
    ) -> bytes:
        """Render a soil property MVT for z/x/y with exact Web Mercator alignment."""
        scale = float(1 << z)
        x_min_norm = x / scale
        x_span = 1.0 / scale
        y_min_norm = y / scale
        y_span = 1.0 / scale

        lons = [
            (x_min_norm + (i + 0.5) * x_span / GRID_SIZE) * 360.0 - 180.0
            for i in range(GRID_SIZE)
        ]
        lats = [
            math.degrees(
                math.atan(
                    math.sinh(
                        math.pi
                        * (1.0 - 2.0 * (y_min_norm + (j + 0.5) * y_span / GRID_SIZE))
                    )
                )
            )
            for j in range(GRID_SIZE)
        ]

        cols = [
            max(0, min(self.ncols - 1, int((lon - self.min_lon) / self.xdim)))
            for lon in lons
        ]
        rows = [
            max(0, min(self.nrows - 1, int((self.max_lat - lat) / self.ydim)))
            for lat in lats
        ]

        unique_rows = sorted(set(rows))
        col_min, col_max = min(cols), max(cols)
        row_width = col_max - col_min + 1
        row_buffers = self._read_tile_rows(unique_rows, col_min, row_width)
        smu_runs = self._extract_smu_runs(rows, cols, col_min, row_width, row_buffers)

        features = []
        smooth_radius = CELL_SIZE * 0.35
        simplify_tol = CELL_SIZE * 0.1
        tex_cache = caches.get("hwsd_texture", {})
        ph_cache = caches.get("hwsd_ph", {})
        oc_cache = caches.get("hwsd_oc", {})
        bd_cache = caches.get("hwsd_bd", {})
        coarse_cache = caches.get("hwsd_coarse", {})
        cec_cache = caches.get("hwsd_cec", {})
        bs_cache = caches.get("hwsd_bs", {})
        drain_cache = caches.get("hwsd_drainage", {})
        wrb_cache = caches.get("hwsd_wrb", {})

        for smu_id, runs in smu_runs.items():
            boxes = [
                shapely.box(
                    run_start * CELL_SIZE,
                    j * CELL_SIZE,
                    (run_end + 1) * CELL_SIZE,
                    (j + 1) * CELL_SIZE,
                )
                for j, run_start, run_end in runs
            ]

            geom = shapely.union_all(boxes)
            if geom.is_empty:
                continue

            try:
                buffered = geom.buffer(smooth_radius, join_style=1).buffer(
                    -smooth_radius, join_style=1
                )
                if not buffered.is_empty:
                    geom = buffered
            except Exception:
                pass

            geom = shapely.simplify(geom, simplify_tol, preserve_topology=True)
            if geom.is_empty:
                continue

            props = {
                "smu_id": smu_id,
                "texture_class": tex_cache.get(smu_id),
                "ph": ph_cache.get(smu_id),
                "organic_carbon": oc_cache.get(smu_id),
                "bulk_density": bd_cache.get(smu_id),
                "coarse_fragments": coarse_cache.get(smu_id),
                "cec_soil": cec_cache.get(smu_id),
                "base_saturation": bs_cache.get(smu_id),
                "drainage_class": drain_cache.get(smu_id),
                "wrb_group": wrb_cache.get(smu_id),
            }
            filtered_props = {k: v for k, v in props.items() if v is not None}

            features.append(
                {
                    "geometry": geom,
                    "properties": filtered_props,
                    "id": smu_id,
                }
            )

        tile_data = mapbox_vector_tile.encode(
            {"name": "soil", "features": features},
            default_options={
                "quantize_bounds": (0, 0, TILE_EXTENT, TILE_EXTENT),
                "y_coord_down": True,
            },
        )
        return tile_data  # type: ignore[no-any-return]
