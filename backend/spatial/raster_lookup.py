"""Spatial lookup implementation for ENVI flat binary rasters (BIL) and .bilz."""

from __future__ import annotations

import os
import struct
import threading
from pathlib import Path

from backend.contracts.spatial_lookup import SpatialLookupService
from backend.domain import Coordinate
from backend.spatial.compressed_raster import (
    BILZReader,
    build_bilz_from_raster,
    parse_hdr_file,
)

MIN_LATITUDE = -90.0
MAX_LATITUDE = 90.0
MIN_LONGITUDE = -180.0
MAX_LONGITUDE = 180.0
BYTES_PER_PIXEL = 2
UINT16_STRUCT = struct.Struct("<H")


class BILRasterSpatialLookupService(SpatialLookupService[int | None]):
    """Resolves geographic coordinates to mapping units using a BIL or .bilz raster."""

    def __init__(
        self,
        bil_path: Path | str,
        hdr_path: Path | str,
        cache_dir: Path | str | None = None,
    ) -> None:
        """Initialize lookup service and parse raster header metadata.

        Supports raw uncompressed `.bil`, prebuilt `.bilz` indexed compressed rasters,
        and compressed `.zip` / `.gz` raster inputs (streamed once into `.bilz`
        inside `cache_dir` without inflating the full ~1.87 GB `.bil` on disk).
        """
        self._bil_path = Path(bil_path)
        self._hdr_path = Path(hdr_path)

        if not self._bil_path.exists():
            raise FileNotFoundError(f"Raster file not found: {self._bil_path}")
        if not self._hdr_path.exists():
            raise FileNotFoundError(f"Header file not found: {self._hdr_path}")

        self._lock = threading.Lock()
        self._bilz_reader: BILZReader | None = None
        self._fd: int | None = None

        suffix = self._bil_path.suffix.lower()
        if suffix == ".bilz":
            self._init_bilz(self._bil_path)
            return

        if suffix in (".zip", ".gz"):
            target_dir = Path(cache_dir) if cache_dir else self._bil_path.parent
            bilz_path = target_dir / f"{self._bil_path.stem.split('.')[0]}.bilz"
            if not bilz_path.exists():
                build_bilz_from_raster(self._bil_path, self._hdr_path, bilz_path)
            self._init_bilz(bilz_path)
            return

        # Parse header metadata for raw .bil
        metadata = parse_hdr_file(self._hdr_path)
        self._ncols = int(metadata.get("ncols", 43200))
        self._nrows = int(metadata.get("nrows", 21600))
        self._xdim = float(metadata.get("xdim", 0.00833333333333333))
        self._ydim = float(metadata.get("ydim", 0.00833333333333333))
        self._nodata = int(metadata.get("nodata", 65535))

        # Calculate grid boundaries
        self._min_lon = float(metadata.get("ulxmap", -179.995833333333)) - (
            self._xdim / 2.0
        )
        self._max_lat = float(metadata.get("ulymap", 89.9958333333333)) + (
            self._ydim / 2.0
        )

        # Open file handle for thread-safe concurrent reads
        self._file = open(self._bil_path, "rb")
        if hasattr(os, "pread"):
            try:
                self._fd = self._file.fileno()
            except (AttributeError, OSError):
                self._fd = None

    def _init_bilz(self, bilz_path: Path) -> None:
        """Initialize reader backed by a compact .bilz file."""
        reader = BILZReader(bilz_path)
        self._bilz_reader = reader
        self._file = reader._file
        self._ncols = reader.ncols
        self._nrows = reader.nrows
        self._xdim = reader.xdim
        self._ydim = reader.ydim
        self._nodata = reader.nodata
        self._min_lon = reader.min_lon
        self._max_lat = reader.max_lat

    def resolve(self, coordinate: Coordinate) -> int | None:
        """Resolve a geographic coordinate into a mapping unit identifier (SMU_ID).

        Args:
            coordinate: The geographic Coordinate to resolve.

        Returns:
            The mapping unit identifier, or None if ocean/NoData/out-of-bounds.
        """
        lat = coordinate.latitude
        lon = coordinate.longitude

        # 1. Bounds verification
        if (
            lat < MIN_LATITUDE
            or lat > MAX_LATITUDE
            or lon < MIN_LONGITUDE
            or lon > MAX_LONGITUDE
        ):
            return None

        # 2. Grid cell index calculation
        col = int((lon - self._min_lon) / self._xdim)
        row = int((self._max_lat - lat) / self._ydim)

        # Clamp right/bottom boundaries
        if lon == MAX_LONGITUDE:
            col = self._ncols - 1
        if lat == MIN_LATITUDE:
            row = self._nrows - 1

        # 3. Off-grid index check
        if col < 0 or col >= self._ncols or row < 0 or row >= self._nrows:
            return None

        if self._bilz_reader is not None:
            return self._bilz_reader.read_pixel(row, col)

        # 4. Binary offset query (2 bytes per pixel for unsigned 16-bit)
        byte_offset = (row * self._ncols + col) * BYTES_PER_PIXEL

        if self._fd is not None:
            data = os.pread(self._fd, BYTES_PER_PIXEL, byte_offset)
        else:
            with self._lock:
                self._file.seek(byte_offset)
                data = self._file.read(BYTES_PER_PIXEL)

        if len(data) < BYTES_PER_PIXEL:
            return None

        val = int(UINT16_STRUCT.unpack(data)[0])

        # 5. Ocean/NoData filtering
        if val in (0, self._nodata):
            return None

        return val

    def close(self) -> None:
        """Close the open file descriptor."""
        if self._bilz_reader is not None:
            self._bilz_reader.close()
            return
        with self._lock:
            if not self._file.closed:
                self._file.close()

    def __del__(self) -> None:
        """Destructor to ensure resources are cleaned up."""
        try:
            self.close()
        except Exception:
            pass
