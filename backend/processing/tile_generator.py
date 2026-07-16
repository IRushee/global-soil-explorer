"""Tile generator for dynamically rendering soil properties as Mapbox Vector Tiles (MVT)."""

import math
import sqlite3
import struct
from pathlib import Path
from typing import Any

import mapbox_vector_tile
import shapely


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
    """Generates map vector tiles from the raw BIL raster and SQLite database."""

    def __init__(self, bil_path: Path | str, db_path: Path | str) -> None:
        """Initialize the tile generator and parse metadata coordinates."""
        self.bil_path = Path(bil_path)
        self.db_path = Path(db_path)

        if not self.bil_path.exists():
            raise FileNotFoundError(f"BIL file not found: {self.bil_path}")
        if not self.db_path.exists():
            raise FileNotFoundError(f"Database not found: {self.db_path}")

        self.ncols = 43200
        self.nrows = 21600
        self.xdim = 0.00833333333333333
        self.ydim = 0.00833333333333333
        self.nodata = 65535
        self.min_lon = -180.0
        self.max_lat = 90.0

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

    def load_layer_cache(self, layer_id: str) -> dict[int, Any]:
        """Query SQLite database and build mapping unit cache for specified layer."""
        cache: dict[int, Any] = {}
        col_name = self.columns.get(layer_id)
        if not col_name:
            return cache

        conn = sqlite3.connect(str(self.db_path))
        cursor = conn.cursor()
        try:
            # Query dominant profile (SEQUENCE=1) and topsoil (LAYER=D1)
            cursor.execute(
                f'SELECT "HWSD2_SMU_ID", "{col_name}" FROM "HWSD2_LAYERS" '
                'WHERE "SEQUENCE" = 1 AND "LAYER" = \'D1\''
            )
            for smu_id, val in cursor.fetchall():
                if smu_id is None or val is None:
                    continue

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

    def generate_tile(
        self, z: int, x: int, y: int, caches: dict[str, dict[int, Any]]
    ) -> bytes:
        """Render a soil property map vector tile (MVT) for coordinate z/x/y."""
        # Calculate WGS84 bounding box for the tile
        lon_min = (x / (1 << z)) * 360.0 - 180.0
        lon_max = ((x + 1) / (1 << z)) * 360.0 - 180.0

        lat_max = math.degrees(
            math.atan(math.sinh(math.pi * (1.0 - 2.0 * (y / (1 << z)))))
        )
        lat_min = math.degrees(
            math.atan(math.sinh(math.pi * (1.0 - 2.0 * ((y + 1) / (1 << z)))))
        )

        # Vector tile internal resolution: 64x64 grid coordinates for fast compilation
        grid_size = 64
        dw = 4096 // grid_size

        lons = [
            lon_min + (i + 0.5) * (lon_max - lon_min) / grid_size
            for i in range(grid_size)
        ]
        lats = [
            lat_max - (j + 0.5) * (lat_max - lat_min) / grid_size
            for j in range(grid_size)
        ]

        cols = [
            max(0, min(self.ncols - 1, int((lon - self.min_lon) / self.xdim)))
            for lon in lons
        ]
        rows = [
            max(0, min(self.nrows - 1, int((self.max_lat - lat) / self.ydim)))
            for lat in lats
        ]

        unique_rows = sorted(list(set(rows)))
        col_min, col_max = min(cols), max(cols)
        row_width = col_max - col_min + 1

        row_buffers: dict[int, bytes] = {}

        # Seek and read row slices from the BIL file
        with open(self.bil_path, "rb") as f:
            for r in unique_rows:
                offset = (r * self.ncols + col_min) * 2
                f.seek(offset)
                row_buffers[r] = f.read(row_width * 2)

        # Group cells by SMU_ID
        smu_cells: dict[int, list[tuple[int, int]]] = {}
        for j in range(grid_size):
            r_idx = rows[j]
            buf = row_buffers.get(r_idx)
            if not buf or len(buf) < row_width * 2:
                continue
            for i in range(grid_size):
                c_idx = cols[i]
                buf_offset = (c_idx - col_min) * 2
                smu_id = struct.unpack_from("<H", buf, buf_offset)[0]

                if smu_id in (0, self.nodata):
                    continue

                if smu_id not in smu_cells:
                    smu_cells[smu_id] = []
                smu_cells[smu_id].append((i, j))

        features = []
        for smu_id, cells in smu_cells.items():
            # Build box geometries in MVT coordinate system (extent 4096)
            boxes = []
            for i, j in cells:
                boxes.append(
                    shapely.box(
                        i * dw,
                        4096 - (j + 1) * dw,
                        (i + 1) * dw,
                        4096 - j * dw,
                    )
                )

            # Union cells with the same SMU_ID to form a single mapping unit polygon
            geom = shapely.union_all(boxes)
            if geom.is_empty:
                continue

            props = {
                "smu_id": smu_id,
                "texture_class": caches.get("hwsd_texture", {}).get(smu_id),
                "ph": caches.get("hwsd_ph", {}).get(smu_id),
                "organic_carbon": caches.get("hwsd_oc", {}).get(smu_id),
                "bulk_density": caches.get("hwsd_bd", {}).get(smu_id),
                "coarse_fragments": caches.get("hwsd_coarse", {}).get(smu_id),
                "cec_soil": caches.get("hwsd_cec", {}).get(smu_id),
                "base_saturation": caches.get("hwsd_bs", {}).get(smu_id),
                "drainage_class": caches.get("hwsd_drainage", {}).get(smu_id),
                "wrb_group": caches.get("hwsd_wrb", {}).get(smu_id),
            }

            # Strip out None values to keep the MVT payload compact
            filtered_props = {k: v for k, v in props.items() if v is not None}

            features.append(
                {
                    "geometry": geom,
                    "properties": filtered_props,
                    "id": smu_id,
                }
            )

        # Encode features as a standard Mapbox Vector Tile (MVT) payload
        tile_data = mapbox_vector_tile.encode({"name": "soil", "features": features})
        return tile_data  # type: ignore
