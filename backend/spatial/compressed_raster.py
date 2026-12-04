"""Compressed row-indexed binary raster (.bilz) reader and streaming builder.

Stores a 16-bit BIL raster as row-level zlib-compressed chunks with an O(1)
row-offset table, skipping all-NoData/ocean rows (0 bytes stored). This shrinks
the ~1.87 GB global HWSD2.bil raster to tens of megabytes while keeping random
coordinate lookups and tile row slices fast using only the Python stdlib.
"""

from __future__ import annotations

import gzip
import os
import struct
import threading
import zipfile
import zlib
from collections import OrderedDict
from pathlib import Path
from typing import BinaryIO

MAGIC = b"BILZ0001"
HEADER_STRUCT = struct.Struct("<8sIIHHdddd")
INDEX_STRUCT = struct.Struct("<QI")
UINT16_STRUCT = struct.Struct("<H")
BYTES_PER_PIXEL = 2
MIN_HDR_PARTS = 2
REQUIRED_NBITS = 16
DEFAULT_XDIM = 0.00833333333333333
DEFAULT_YDIM = 0.00833333333333333
DEFAULT_NODATA = 65535


def parse_hdr_file(hdr_path: Path) -> dict[str, str]:
    """Parse key-value pairs from an ENVI .hdr file."""
    metadata: dict[str, str] = {}
    with open(hdr_path, encoding="utf-8", errors="replace") as f:
        for line in f:
            stripped = line.strip()
            if not stripped or stripped.startswith("#"):
                continue
            parts = stripped.replace("=", " ").split()
            if len(parts) >= MIN_HDR_PARTS:
                metadata[parts[0].lower()] = parts[1]
    return metadata


def _open_raster_stream(source_path: Path) -> tuple[BinaryIO, zipfile.ZipFile | None]:
    """Open a raw .bil, .gz, or .zip archive containing a .bil as a binary stream."""
    suffix = source_path.suffix.lower()
    if suffix == ".zip" or zipfile.is_zipfile(source_path):
        zf = zipfile.ZipFile(source_path, "r")
        bil_members = [
            m for m in zf.infolist()
            if not m.is_dir() and Path(m.filename).suffix.lower() == ".bil"
        ]
        if not bil_members:
            zf.close()
            raise FileNotFoundError(f"No .bil entry found inside ZIP: {source_path}")
        return zf.open(bil_members[0], "r"), zf  # type: ignore[return-value]
    if suffix == ".gz":
        return gzip.open(source_path, "rb"), None  # type: ignore[return-value]
    return open(source_path, "rb"), None


def _read_exact(stream: BinaryIO, size: int, source_path: Path) -> bytes:
    """Read an exact byte count from a binary stream."""
    chunks: list[bytes] = []
    remaining = size
    while remaining > 0:
        chunk = stream.read(remaining)
        if not chunk:
            break
        chunks.append(chunk)
        remaining -= len(chunk)
    data = b"".join(chunks)
    if len(data) < size:
        raise EOFError(f"Unexpected EOF reading BIL row from {source_path}")
    return data


def build_bilz_from_raster(
    source_path: Path,
    hdr_path: Path,
    dest_path: Path,
    compression_level: int = 6,
) -> Path:
    """Stream a raw or compressed BIL raster into a compact .bilz indexed file.

    Never materializes the full uncompressed raster on disk; processes one row
    at a time (~86 KB RAM for HWSD v2.0).
    """
    meta = parse_hdr_file(hdr_path)
    ncols = int(meta.get("ncols", 43200))
    nrows = int(meta.get("nrows", 21600))
    nbits = int(meta.get("nbits", REQUIRED_NBITS))
    nodata = int(meta.get("nodata", DEFAULT_NODATA))
    xdim = float(meta.get("xdim", DEFAULT_XDIM))
    ydim = float(meta.get("ydim", DEFAULT_YDIM))
    min_lon = float(meta.get("ulxmap", -179.995833333333)) - (xdim / 2.0)
    max_lat = float(meta.get("ulymap", 89.9958333333333)) + (ydim / 2.0)

    if nbits != REQUIRED_NBITS:
        raise ValueError(f"Only 16-bit BIL rasters are supported, got nbits={nbits}")

    row_byte_len = ncols * BYTES_PER_PIXEL
    nodata_row = struct.pack("<H", nodata) * ncols
    zero_row = b"\x00\x00" * ncols

    dest_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = dest_path.with_suffix(dest_path.suffix + ".tmp")

    header_bytes = HEADER_STRUCT.pack(
        MAGIC, nrows, ncols, nbits, nodata, min_lon, max_lat, xdim, ydim
    )
    index_table_offset = HEADER_STRUCT.size
    data_start_offset = index_table_offset + nrows * INDEX_STRUCT.size

    stream, zf = _open_raster_stream(source_path)
    index_entries: list[tuple[int, int]] = []

    try:
        with open(tmp_path, "wb") as out_f:
            out_f.write(header_bytes)
            out_f.write(b"\x00" * (nrows * INDEX_STRUCT.size))
            cursor_offset = data_start_offset

            for _ in range(nrows):
                row_bytes = _read_exact(stream, row_byte_len, source_path)
                if row_bytes in (nodata_row, zero_row):
                    index_entries.append((0, 0))
                else:
                    compressed = zlib.compress(row_bytes, level=compression_level)
                    out_f.write(compressed)
                    comp_len = len(compressed)
                    index_entries.append((cursor_offset, comp_len))
                    cursor_offset += comp_len

            out_f.seek(index_table_offset)
            index_buf = bytearray(nrows * INDEX_STRUCT.size)
            for i, (offset, comp_len) in enumerate(index_entries):
                INDEX_STRUCT.pack_into(
                    index_buf, i * INDEX_STRUCT.size, offset, comp_len
                )
            out_f.write(index_buf)
    finally:
        stream.close()
        if zf is not None:
            zf.close()

    tmp_path.replace(dest_path)
    return dest_path


class BILZReader:
    """Thread-safe random-access reader for .bilz compressed row-indexed rasters."""

    def __init__(self, bilz_path: Path | str, row_cache_size: int = 2048) -> None:
        self.path = Path(bilz_path)
        self._file = open(self.path, "rb")
        self._lock = threading.Lock()
        self._row_cache_size = max(1, row_cache_size)
        self._row_cache: OrderedDict[int, bytes | None] = OrderedDict()
        self._fd: int | None = None
        if hasattr(os, "pread"):
            try:
                self._fd = self._file.fileno()
            except (AttributeError, OSError):
                self._fd = None

        header_data = self._file.read(HEADER_STRUCT.size)
        if len(header_data) < HEADER_STRUCT.size:
            self._file.close()
            raise ValueError(f"Invalid .bilz file (truncated header): {self.path}")

        (
            magic,
            self.nrows,
            self.ncols,
            self.nbits,
            self.nodata,
            self.min_lon,
            self.max_lat,
            self.xdim,
            self.ydim,
        ) = HEADER_STRUCT.unpack(header_data)

        if magic != MAGIC:
            self._file.close()
            raise ValueError(f"Invalid .bilz magic header in {self.path}")

        index_bytes = self._file.read(self.nrows * INDEX_STRUCT.size)
        if len(index_bytes) < self.nrows * INDEX_STRUCT.size:
            self._file.close()
            raise ValueError(f"Truncated .bilz row index table in {self.path}")

        self._row_index: list[tuple[int, int]] = list(
            INDEX_STRUCT.iter_unpack(index_bytes)
        )

    @property
    def closed(self) -> bool:
        """Whether the underlying file handle is closed."""
        return self._file.closed

    def get_row(self, row: int) -> bytes | None:
        """Return decompressed bytes for a row, or None if the row is empty/NoData."""
        if row < 0 or row >= self.nrows:
            return None

        offset, comp_len = self._row_index[row]
        if comp_len == 0:
            return None

        with self._lock:
            cached = self._row_cache.get(row)
            if cached is not None:
                self._row_cache.move_to_end(row)
                return cached
            if self._fd is None:
                self._file.seek(offset)
                compressed = self._file.read(comp_len)

        if self._fd is not None:
            compressed = os.pread(self._fd, comp_len, offset)

        row_bytes = zlib.decompress(compressed)

        with self._lock:
            self._row_cache[row] = row_bytes
            self._row_cache.move_to_end(row)
            while len(self._row_cache) > self._row_cache_size:
                self._row_cache.popitem(last=False)

        return row_bytes

    def _decompress_missing(
        self, missing: list[tuple[int, int, int]], raw_misses: list[tuple[int, bytes]]
    ) -> list[tuple[int, bytes]]:
        """Decompress missing `.bilz` rows using lock-free pread when available."""
        if self._fd is not None:
            fd = self._fd
            return [
                (row, zlib.decompress(os.pread(fd, comp_len, offset)))
                for row, offset, comp_len in missing
            ]
        return [(row, zlib.decompress(comp)) for row, comp in raw_misses]

    def get_rows(
        self, rows: list[int] | tuple[int, ...]
    ) -> dict[int, bytes | None]:
        """Batch-fetch decompressed rows, checking LRU cache in a single lock."""
        results: dict[int, bytes | None] = {}
        missing: list[tuple[int, int, int]] = []
        raw_misses: list[tuple[int, bytes]] = []

        with self._lock:
            for row in rows:
                if row < 0 or row >= self.nrows or row in results:
                    continue
                offset, comp_len = self._row_index[row]
                if comp_len == 0:
                    results[row] = None
                    continue
                cached = self._row_cache.get(row)
                if cached is not None:
                    self._row_cache.move_to_end(row)
                    results[row] = cached
                else:
                    missing.append((row, offset, comp_len))

            if missing and self._fd is None:
                for row, offset, comp_len in missing:
                    self._file.seek(offset)
                    raw_misses.append((row, self._file.read(comp_len)))

        if missing:
            decompressed = self._decompress_missing(missing, raw_misses)
            with self._lock:
                for row, row_bytes in decompressed:
                    results[row] = row_bytes
                    self._row_cache[row] = row_bytes
                    self._row_cache.move_to_end(row)
                while len(self._row_cache) > self._row_cache_size:
                    self._row_cache.popitem(last=False)

        return results

    def read_pixel(self, row: int, col: int) -> int | None:
        """Read a single uint16 pixel at (row, col), returning None for NoData/0."""
        if col < 0 or col >= self.ncols:
            return None
        row_bytes = self.get_row(row)
        if row_bytes is None:
            return None
        val = int(UINT16_STRUCT.unpack_from(row_bytes, col * BYTES_PER_PIXEL)[0])
        if val in (0, self.nodata):
            return None
        return val

    def close(self) -> None:
        """Close the underlying file descriptor."""
        with self._lock:
            if not self._file.closed:
                self._file.close()
            self._row_cache.clear()


def find_compressed_raster_in_dir(raw_dir: Path) -> Path | None:
    """Locate a compressed HWSD raster (.bilz, .bil.gz, or .zip) in a directory."""
    for candidate_name in ("HWSD2.bilz", "HWSD2.bil.gz", "HWSD2.bil.zip", "HWSD2.zip"):
        candidate = raw_dir / candidate_name
        if candidate.is_file():
            return candidate
    for pattern in ("*.bilz", "*.bil.gz", "*.zip"):
        matches = sorted(raw_dir.glob(pattern))
        if matches:
            return matches[0]
    return None
