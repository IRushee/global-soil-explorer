"""Tile generator for dynamically rendering soil properties from BIL raster."""

import math
import sqlite3
import struct
import zlib
from pathlib import Path
from typing import Any


def hex_to_rgb(hex_str: str) -> tuple[int, int, int]:
    """Convert a hex color string to an RGB tuple."""
    hex_str = hex_str.lstrip("#")
    return tuple(int(hex_str[i : i + 2], 16) for i in (0, 2, 4))  # type: ignore


def interpolate_color(
    val: float, stops: list[float], colors_hex: list[str]
) -> tuple[int, int, int]:
    """Interpolate RGB color value linearly between stops."""
    colors = [hex_to_rgb(c) for c in colors_hex]
    if val <= stops[0]:
        return colors[0]
    if val >= stops[-1]:
        return colors[-1]

    # Find the current interval
    for i in range(len(stops) - 1):
        s0, s1 = stops[i], stops[i + 1]
        if s0 <= val <= s1:
            t = (val - s0) / (s1 - s0)
            c0, c1 = colors[i], colors[i + 1]
            r = int(c0[0] + t * (c1[0] - c0[0]))
            g = int(c0[1] + t * (c1[1] - c0[1]))
            b = int(c0[2] + t * (c1[2] - c0[2]))
            return r, g, b
    return colors[0]


def get_categorical_color(
    val: int, values: list[int], colors_hex: list[str], default_hex: str
) -> tuple[int, int, int]:
    """Resolve categorical values to RGB colors."""
    try:
        idx = values.index(val)
        return hex_to_rgb(colors_hex[idx])
    except (ValueError, IndexError):
        return hex_to_rgb(default_hex)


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


def generate_png_bytes(pixels: list[list[tuple[int, int, int]]]) -> bytes:
    """Generate a 256x256 RGB PNG image from a pixel grid in pure Python."""
    width = 256
    height = 256

    png = bytearray(b"\x89PNG\r\n\x1a\n")

    # IHDR chunk
    # Width, Height, Bit depth (8), Color type (2: RGB),
    # Compression (0), Filter (0), Interlace (0)
    ihdr_data = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)

    def make_chunk(tag: bytes, data: bytes) -> bytes:
        chunk = tag + data
        crc = zlib.crc32(chunk)
        return struct.pack(">I", len(data)) + chunk + struct.pack(">I", crc)

    png += make_chunk(b"IHDR", ihdr_data)

    # IDAT chunk (pixel data compressed with zlib)
    raw_data = bytearray()
    for row in pixels:
        raw_data.append(0)  # Filter byte 0
        for r, g, b in row:
            raw_data.append(r)
            raw_data.append(g)
            raw_data.append(b)

    idat_data = zlib.compress(raw_data)
    png += make_chunk(b"IDAT", idat_data)

    # IEND chunk
    png += make_chunk(b"IEND", b"")

    return bytes(png)


class TileGenerator:
    """Generates map tiles from the raw BIL raster and SQLite database."""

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

        self.styles: dict[str, dict[str, Any]] = {
            "hwsd_ph": {
                "type": "continuous",
                "stops": [4.0, 5.5, 7.0, 8.2, 9.5],
                "colors": ["#ef4444", "#f59e0b", "#eab308", "#10b981", "#3b82f6"],
            },
            "hwsd_oc": {
                "type": "continuous",
                "stops": [0.0, 2.5, 5.0],
                "colors": ["#fef08a", "#ca8a04", "#713f12"],
            },
            "hwsd_bd": {
                "type": "continuous",
                "stops": [0.8, 1.3, 1.8],
                "colors": ["#eff6ff", "#60a5fa", "#1e3a8a"],
            },
            "hwsd_coarse": {
                "type": "continuous",
                "stops": [0.0, 20.0, 40.0, 60.0, 80.0],
                "colors": ["#fff7ed", "#ffedd5", "#fed7aa", "#fdbb2d", "#ea580c"],
            },
            "hwsd_cec": {
                "type": "continuous",
                "stops": [0.0, 24.0, 48.0],
                "colors": ["#f3e8ff", "#c084fc", "#581c87"],
            },
            "hwsd_bs": {
                "type": "continuous",
                "stops": [0.0, 50.0, 100.0],
                "colors": ["#ecfdf5", "#34d399", "#065f46"],
            },
            "hwsd_texture": {
                "type": "categorical",
                "values": [1, 2, 3],
                "colors": ["#f59e0b", "#ca8a04", "#713f12"],
                "default": "#713f12",
            },
            "hwsd_drainage": {
                "type": "categorical",
                "values": [1, 2, 3],
                "colors": ["#fee2e2", "#bfdbfe", "#2563eb"],
                "default": "#2563eb",
            },
            "hwsd_wrb": {
                "type": "categorical",
                "values": [1, 2, 3],
                "colors": ["#fbcfe8", "#db2777", "#4c0519"],
                "default": "#db2777",
            },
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

                mapped: int | float | None = None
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
        self, layer_id: str, z: int, x: int, y: int, layer_cache: dict[int, Any]
    ) -> bytes:
        """Render a 256x256 soil property map tile image."""
        lons = [
            ((x + px / 256.0) / (1 << z)) * 360.0 - 180.0 for px in range(256)
        ]
        lats = [
            math.degrees(
                math.atan(
                    math.sinh(
                        math.pi * (1.0 - 2.0 * ((y + py / 256.0) / (1 << z)))
                    )
                )
            )
            for py in range(256)
        ]

        cols = [
            max(0, min(self.ncols - 1, int((lon - self.min_lon) / self.xdim)))
            for lon in lons
        ]
        rows = [
            max(0, min(self.nrows - 1, int((self.max_lat - lat) / self.ydim)))
            for lat in lats
        ]

        style = self.styles.get(layer_id) or {
            "type": "continuous",
            "stops": [0.0, 100.0],
            "colors": ["#000000", "#000000"],
        }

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

        pixels: list[list[tuple[int, int, int]]] = []
        for r_idx in rows:
            row_pixels = []
            buf = row_buffers.get(r_idx)
            if not buf or len(buf) < row_width * 2:
                row_pixels = [(0, 0, 0)] * 256
            else:
                for c_idx in cols:
                    buf_offset = (c_idx - col_min) * 2
                    smu_id = struct.unpack_from("<H", buf, buf_offset)[0]

                    if smu_id in (0, self.nodata):
                        row_pixels.append((0, 0, 0))  # Transparent/Ocean
                        continue

                    val = layer_cache.get(smu_id)
                    if val is None:
                        row_pixels.append((0, 0, 0))
                        continue

                    if style["type"] == "continuous":
                        color = interpolate_color(
                            val, style["stops"], style["colors"]
                        )
                    else:
                        color = get_categorical_color(
                            val,
                            style["values"],
                            style["colors"],
                            style["default"],
                        )
                    row_pixels.append(color)
            pixels.append(row_pixels)

        return generate_png_bytes(pixels)
