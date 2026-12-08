"""Tile generator for dynamically rendering soil properties as Mapbox Vector Tiles."""

from __future__ import annotations

import array
import hashlib
import math
import os
import re
import sqlite3
import struct
import sys
import threading
from bisect import bisect_left, bisect_right
from collections import OrderedDict, defaultdict
from collections.abc import Callable, Sequence
from functools import lru_cache
from pathlib import Path
from typing import Any

import mapbox_vector_tile
import numpy as np
import shapely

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
_OVERVIEW_512_MAX_ZOOM = 3
_OVERVIEW_512_SIZE = 512
_OVERVIEW_QUANT_MAX_ZOOM = 3
_OVERVIEW_DENSE_SMU_THRESHOLD = 64
_UNIT_SQUARE_LEN = 4
_SLAB_RING_MIN_VERTS = 32
_SLAB_MIN_HOLES = 4
_MVT_CMD_MOVETO_ONE = 9
_MVT_CMD_CLOSEPATH = 15
_PROTO_UINT32_MASK = 0xFFFFFFFF
_VARINT_CONT_BIT = 0x80
_UINT16_LUT_SIZE = 65536

_OVERVIEW_QUANT_STEPS: dict[str, float] = {
    "ph": 0.15,
    "total_n": 0.15,
    "gypsum_pct": 0.15,
    "organic_carbon": 0.15,
    "bulk_density": 0.15,
    "elec_cond": 0.15,
    "cec_soil": 0.5,
    "caco3_pct": 0.5,
    "esp_pct": 0.5,
    "coarse_fragments": 1.0,
    "base_saturation": 1.0,
    "sand_pct": 1.0,
    "silt_pct": 1.0,
    "clay_pct": 1.0,
    "awc_mm": 1.0,
    "share_pct": 1.0,
}

_DOUBLE_STRUCT = struct.Struct("<d")
_MIN_LOOP_LEN = 3
_LINETO_LUT_LEN = 2048


def _encode_varint(n: int, out: bytearray) -> None:
    """Append an unsigned base-128 varint to `out`."""
    while n >= _VARINT_CONT_BIT:
        out.append((n & 0x7F) | _VARINT_CONT_BIT)
        n >>= 7
    out.append(n)


def _zigzag32(v: int) -> int:
    """Encode a signed 32-bit integer as MVT zigzag unsigned int."""
    return (v << 1) if v >= 0 else ((-v) << 1) - 1


def _encode_zigzag_bytes(v: int) -> bytes:
    """Fallback varint byte encoder for out-of-range MVT coordinate deltas."""
    buf = bytearray()
    _encode_varint(_zigzag32(v), buf)
    return bytes(buf)


def _encode_varint_bytes(n: int) -> bytes:
    """Encode a single unsigned integer to MVT varint bytes."""
    buf = bytearray()
    _encode_varint(n, buf)
    return bytes(buf)


_ZIGZAG_DELTA_BYTES: tuple[bytes, ...] = tuple(
    _encode_zigzag_bytes(d) for d in range(-TILE_EXTENT, TILE_EXTENT + 1)
)
_LINETO_CMD_BYTES: tuple[bytes, ...] = tuple(
    _encode_varint_bytes(2 | (cnt << 3)) for cnt in range(_LINETO_LUT_LEN)
)


def _ring_area2_and_bbox(
    ring: list[tuple[int, int]],
) -> tuple[int, int, int, int, int]:
    """Compute doubled signed area (y-down > 0 for exterior) and bounding box."""
    minx = maxx = ring[0][0]
    miny = maxy = ring[0][1]
    area2 = 0
    n = len(ring)
    for idx in range(n):
        x0, y0 = ring[idx]
        x1, y1 = ring[idx + 1] if idx + 1 < n else ring[0]
        area2 += x0 * y1 - x1 * y0
        if x0 < minx:
            minx = x0
        elif x0 > maxx:
            maxx = x0
        if y0 < miny:
            miny = y0
        elif y0 > maxy:
            maxy = y0
    return area2, minx, miny, maxx, maxy


def _point_in_ring(px: float, py: float, ring: list[tuple[int, int]]) -> bool:
    """Fast ray-casting point-in-polygon check for orthogonal grid rings."""
    inside = False
    x0, y0 = ring[-1]
    for x1, y1 in ring:
        if x0 == x1 and ((y0 > py) != (y1 > py)) and px < x0:
            inside = not inside
        elif y0 != y1 and ((y0 > py) != (y1 > py)):
            if px < (x0 - x1) * (py - y1) / (y0 - y1) + x1:
                inside = not inside
        x0, y0 = x1, y1
    return inside


_VERTEX_SHIFT = 10
_VERTEX_MASK = (1 << _VERTEX_SHIFT) - 1


def _measure_unit_square(
    pts_packed: list[int],
    cell_step: int,
) -> tuple[int, int, int, int, int, list[tuple[int, int]]] | None:
    """Measure a 4-vertex orthogonal unit square in O(1)."""
    mask = _VERTEX_MASK
    shift = _VERTEX_SHIFT
    p0, p1, p2, p3 = pts_packed
    x0 = (p0 & mask) * cell_step
    y0 = (p0 >> shift) * cell_step
    x1 = (p1 & mask) * cell_step
    y1 = (p1 >> shift) * cell_step
    x2 = (p2 & mask) * cell_step
    y2 = (p2 >> shift) * cell_step
    x3 = (p3 & mask) * cell_step
    y3 = (p3 >> shift) * cell_step
    area2 = (
        x0 * y1 - x1 * y0
        + x1 * y2 - x2 * y1
        + x2 * y3 - x3 * y2
        + x3 * y0 - x0 * y3
    )
    if area2 == 0:
        return None
    minx = x0 if x0 < x2 else x2
    maxx = x2 if x0 < x2 else x0
    miny = y0 if y0 < y2 else y2
    maxy = y2 if y0 < y2 else y0
    return area2, minx, miny, maxx, maxy, [(x0, y0), (x1, y1), (x2, y2), (x3, y3)]


def _compress_and_measure_simple(
    pts_packed: list[int],
    cell_step: int,
) -> tuple[int, int, int, int, int, list[tuple[int, int]]] | None:
    """Drop colinear vertices, scale, and compute area2 + bbox in one pass."""
    n = len(pts_packed)
    if n < _MIN_LOOP_LEN:
        return None
    if n == _UNIT_SQUARE_LEN:
        return _measure_unit_square(pts_packed, cell_step)
    mask = _VERTEX_MASK
    shift = _VERTEX_SHIFT
    prev_packed = pts_packed[-1]
    cur_packed = pts_packed[0]
    compressed: list[tuple[int, int]] = []
    minx = 1 << 30
    miny = 1 << 30
    maxx = -1
    maxy = -1
    area2 = 0
    has_prev_pt = False
    sx0 = sy0 = px = py = 0

    for idx in range(n):
        nxt_packed = pts_packed[idx + 1] if idx + 1 < n else pts_packed[0]
        if ((cur_packed - prev_packed) & 1) != ((nxt_packed - cur_packed) & 1):
            sx = (cur_packed & mask) * cell_step
            sy = (cur_packed >> shift) * cell_step
            compressed.append((sx, sy))
            if sx < minx:  # noqa: PLR1730
                minx = sx
            if sx > maxx:  # noqa: PLR1730
                maxx = sx
            if sy < miny:  # noqa: PLR1730
                miny = sy
            if sy > maxy:  # noqa: PLR1730
                maxy = sy
            if has_prev_pt:
                area2 += px * sy - sx * py
            else:
                sx0, sy0 = sx, sy
                has_prev_pt = True
            px, py = sx, sy
        prev_packed = cur_packed
        cur_packed = nxt_packed

    if len(compressed) < _MIN_LOOP_LEN:
        return None
    area2 += px * sy0 - sx0 * py
    return area2, minx, miny, maxx, maxy, compressed


def _split_and_measure_loop(
    raw: list[int],
    has_branch: bool,
    cell_step: int,
) -> list[tuple[int, int, int, int, int, list[tuple[int, int]]]]:
    """Split pinch-point cycles when branched, then compress and measure."""
    if not has_branch:
        measured = _compress_and_measure_simple(raw, cell_step)
        return [measured] if measured is not None else []

    stack: list[int] = []
    pos: dict[int, int] = {}
    simple_loops: list[list[int]] = []
    for vertex in raw:
        start = pos.get(vertex)
        if start is not None:
            sub = stack[start:]
            for sv in sub:
                del pos[sv]
            del stack[start:]
            simple_loops.append(sub)
        pos[vertex] = len(stack)
        stack.append(vertex)
    if stack:
        simple_loops.append(stack)

    measured_rings: list[tuple[int, int, int, int, int, list[tuple[int, int]]]] = []
    for pts_packed in simple_loops:
        measured = _compress_and_measure_simple(pts_packed, cell_step)
        if measured is not None:
            measured_rings.append(measured)
    return measured_rings


def _extract_raw_loops(
    adj: dict[int, int | list[int]],
) -> list[tuple[list[int], bool]]:
    """Trace all closed cycles from compact vertex->target adjacency maps."""
    raw_loops: list[tuple[list[int], bool]] = []
    mask = _VERTEX_MASK
    shift = _VERTEX_SHIFT
    while adj:
        u0, val0 = adj.popitem()
        if isinstance(val0, int):
            v0 = val0
            has_branch = False
        else:
            v0 = val0.pop()
            has_branch = True
            if len(val0) == 1:
                adj[u0] = val0[0]
            elif val0:
                adj[u0] = val0
        raw = [u0]
        prev, cur = u0, v0
        while cur != u0:
            raw.append(cur)
            entry = adj.pop(cur)
            if isinstance(entry, int):
                nxt = entry
            else:
                has_branch = True
                cx = cur & mask
                cy = cur >> shift
                dx = cx - (prev & mask)
                dy = cy - (prev >> shift)
                pref = ((cy + dx) << shift) | (cx - dy)
                if pref in entry:
                    entry.remove(pref)
                    nxt = pref
                else:
                    nxt = entry.pop()
                if len(entry) == 1:
                    adj[cur] = entry[0]
                elif entry:
                    adj[cur] = entry
            prev, cur = cur, nxt
        raw_loops.append((raw, has_branch))
    return raw_loops


def _build_slab_ring_index(
    ring: list[tuple[int, int]],
) -> tuple[list[int], list[list[int]]]:
    """Build sweep-line DP horizontal slab crossings for O(log V) point checks."""
    ys = sorted({pt[1] for pt in ring})
    n_slabs = len(ys) - 1
    if n_slabs <= 0:
        return ys, []
    adds: list[list[int]] = [[] for _ in range(n_slabs + 1)]
    rems: list[list[int]] = [[] for _ in range(n_slabs + 1)]
    x0, y0 = ring[-1]
    for x1, y1 in ring:
        if x0 == x1 and y0 != y1:
            y_lo, y_hi = (y0, y1) if y0 < y1 else (y1, y0)
            adds[bisect_left(ys, y_lo)].append(x0)
            rems[bisect_left(ys, y_hi)].append(x0)
        x0, y0 = x1, y1

    active: dict[int, int] = {}
    slabs: list[list[int]] = []
    for k in range(n_slabs):
        for x in adds[k]:
            active[x] = active.get(x, 0) + 1
        for x in rems[k]:
            cnt = active[x] - 1
            if cnt > 0:
                active[x] = cnt
            else:
                del active[x]
        slabs.append(sorted(x for x, cnt in active.items() for _ in range(cnt)))
    return ys, slabs


def _point_in_slab_index(
    px: float,
    py: float,
    slab_idx: tuple[list[int], list[list[int]]],
) -> bool:
    """Query ring containment via binary search over DP horizontal slab crossings."""
    ys, slabs = slab_idx
    s_idx = bisect_right(ys, py) - 1
    if s_idx < 0 or s_idx >= len(slabs):
        return False
    return bool(bisect_right(slabs[s_idx], px) & 1)


def _assign_holes_to_exteriors(
    exteriors: list[tuple[int, int, int, int, int, list[tuple[int, int]]]],
    holes: list[tuple[int, int, int, int, int, list[tuple[int, int]]]],
    cell_step: int,
) -> list[list[list[tuple[int, int]]]]:
    """Assign each hole ring to its smallest enclosing exterior via binary search."""
    exteriors.sort(key=lambda item: item[0])
    ext_areas = [ext[0] for ext in exteriors]
    polygons: list[list[list[tuple[int, int]]]] = [[ext[5]] for ext in exteriors]
    half_cell = 0.5 * cell_step
    use_slabs = len(holes) >= _SLAB_MIN_HOLES
    slab_cache: dict[int, tuple[list[int], list[list[int]]]] = {}
    n_ext = len(exteriors)

    for h_area2, h_minx, h_miny, h_maxx, h_maxy, h_ring in holes:
        tl_x, tl_y = min(h_ring, key=lambda pt: (pt[1], pt[0]))
        probe_x = tl_x + half_cell
        probe_y = tl_y + half_cell
        start_idx = bisect_right(ext_areas, h_area2)
        for idx in range(start_idx, n_ext):
            _, e_minx, e_miny, e_maxx, e_maxy, e_ring = exteriors[idx]
            if not (
                e_minx <= h_minx
                and e_miny <= h_miny
                and e_maxx >= h_maxx
                and e_maxy >= h_maxy
            ):
                continue
            if use_slabs and len(e_ring) >= _SLAB_RING_MIN_VERTS:
                slab_idx = slab_cache.get(idx)
                if slab_idx is None:
                    slab_idx = _build_slab_ring_index(e_ring)
                    slab_cache[idx] = slab_idx
                inside = _point_in_slab_index(probe_x, probe_y, slab_idx)
            else:
                inside = _point_in_ring(probe_x, probe_y, e_ring)
            if inside:
                polygons[idx].append(h_ring)
                break
    return polygons


def _trace_group_polygons(
    adj: dict[int, int | list[int]],
    cell_step: int,
) -> list[list[list[tuple[int, int]]]]:
    """Trace directed grid edges into valid OGC polygons `[exterior, *holes]`."""
    raw_loops = _extract_raw_loops(adj)
    exteriors: list[tuple[int, int, int, int, int, list[tuple[int, int]]]] = []
    holes: list[tuple[int, int, int, int, int, list[tuple[int, int]]]] = []
    for raw, has_branch in raw_loops:
        for area2, minx, miny, maxx, maxy, ring in _split_and_measure_loop(
            raw, has_branch, cell_step
        ):
            if area2 > 0:
                exteriors.append((area2, minx, miny, maxx, maxy, ring))
            elif area2 < 0:
                holes.append((-area2, minx, miny, maxx, maxy, ring))

    if not exteriors:
        return []
    if not holes:
        return [[ext[5]] for ext in exteriors]
    if len(exteriors) == 1:
        return [[exteriors[0][5], *(h[5] for h in holes)]]
    return _assign_holes_to_exteriors(exteriors, holes, cell_step)


def _trace_grid_polygons(
    gid_grid: list[int] | Any,
    n_rows: int,
    n_cols: int,
    cell_step: int,
) -> dict[int, list[list[list[tuple[int, int]]]]]:
    """Extract oriented polygon ring sets directly from a label grid via NumPy."""
    cgrid = np.asarray(gid_grid, dtype=np.int32).reshape(n_rows, n_cols)
    padded = np.full((n_rows + 2, n_cols + 2), -1, dtype=np.int32)
    padded[1:-1, 1:-1] = cgrid
    valid = cgrid >= 0
    adjs: dict[int, dict[int, int | list[int]]] = {}

    edge_specs = (
        (valid & (padded[:-2, 1:-1] != cgrid), 0, 0, 0, 1),
        (valid & (padded[1:-1, 2:] != cgrid), 0, 1, 1, 1),
        (valid & (padded[2:, 1:-1] != cgrid), 1, 1, 1, 0),
        (valid & (padded[1:-1, :-2] != cgrid), 1, 0, 0, 0),
    )
    for mask, dr0, dc0, dr1, dc1 in edge_specs:
        rs, cs = np.nonzero(mask)
        if len(rs) == 0:
            continue
        gs = cgrid[rs, cs]
        u_vals = ((rs + dr0) << _VERTEX_SHIFT) | (cs + dc0)
        v_vals = ((rs + dr1) << _VERTEX_SHIFT) | (cs + dc1)
        for g_val, u_val, v_val in zip(gs.tolist(), u_vals.tolist(), v_vals.tolist()):
            adj = adjs.get(g_val)
            if adj is None:
                adjs[g_val] = {u_val: v_val}
            else:
                existing = adj.get(u_val)
                if existing is None:
                    adj[u_val] = v_val
                elif isinstance(existing, int):
                    adj[u_val] = [existing, v_val]
                else:
                    existing.append(v_val)

    result: dict[int, list[list[list[tuple[int, int]]]]] = {}
    for gid, adj in adjs.items():
        polys = _trace_group_polygons(adj, cell_step)
        if polys:
            result[gid] = polys
    return result


def _encode_mvt_value(val: Any) -> tuple[tuple[type, Any], bytes]:
    """Encode an MVT property value and return a deduplication key + protobuf bytes."""
    buf = bytearray()
    if isinstance(val, bool):
        key: tuple[type, Any] = (bool, val)
        buf.append(0x38)
        buf.append(1 if val else 0)
    elif isinstance(val, int):
        key = (int, val)
        if val >= 0:
            buf.append(0x20)
            _encode_varint(val, buf)
        else:
            buf.append(0x30)
            _encode_varint(_zigzag32(val), buf)
    elif isinstance(val, float):
        key = (float, val)
        buf.append(0x19)
        buf.extend(_DOUBLE_STRUCT.pack(val))
    else:
        text = str(val)
        key = (str, text)
        raw = text.encode("utf-8")
        buf.append(0x0A)
        _encode_varint(len(raw), buf)
        buf.extend(raw)
    return key, bytes(buf)


def _encode_mvt_polygons(polygons: list[list[list[tuple[int, int]]]]) -> bytearray:
    """Encode oriented MVT polygon rings `[exterior, *holes]` to packed varints."""
    geom_buf = bytearray()
    extend = geom_buf.extend
    lut = _ZIGZAG_DELTA_BYTES
    cmd_lut = _LINETO_CMD_BYTES
    offset = TILE_EXTENT
    cmd_limit = _LINETO_LUT_LEN
    cx = 0
    cy = 0
    for rings in polygons:
        for ring in rings:
            n = len(ring)
            it = iter(ring)
            x0, y0 = next(it)
            dx = x0 - cx
            dy = y0 - cy
            extend(b"\x09")
            extend(
                lut[dx + offset]
                if -offset <= dx <= offset
                else _encode_zigzag_bytes(dx)
            )
            extend(
                lut[dy + offset]
                if -offset <= dy <= offset
                else _encode_zigzag_bytes(dy)
            )
            cx, cy = x0, y0
            cnt = n - 1
            extend(
                cmd_lut[cnt]
                if cnt < cmd_limit
                else _encode_varint_bytes(2 | (cnt << 3))
            )
            for px, py in it:
                dx = px - cx
                dy = py - cy
                extend(
                    lut[dx + offset]
                    if -offset <= dx <= offset
                    else _encode_zigzag_bytes(dx)
                )
                extend(
                    lut[dy + offset]
                    if -offset <= dy <= offset
                    else _encode_zigzag_bytes(dy)
                )
                cx, cy = px, py
            extend(b"\x0f")
    return geom_buf


def _encode_mvt_feature(  # noqa: PLR0913
    feat_id: int,
    props: dict[str, Any],
    polygons: list[list[list[tuple[int, int]]]],
    key_indices: dict[str, int],
    keys: list[str],
    val_indices: dict[tuple[type, Any], int],
    encoded_values: list[bytes],
) -> bytearray:
    """Encode a single MVT v2 polygon Feature message."""
    geom_buf = _encode_mvt_polygons(polygons)
    tags_buf = bytearray()
    for prop_key, prop_val in props.items():
        if prop_val is None:
            continue
        k_idx = key_indices.get(prop_key)
        if k_idx is None:
            k_idx = len(keys)
            key_indices[prop_key] = k_idx
            keys.append(prop_key)
        v_key, v_raw = _encode_mvt_value(prop_val)
        v_idx = val_indices.get(v_key)
        if v_idx is None:
            v_idx = len(encoded_values)
            val_indices[v_key] = v_idx
            encoded_values.append(v_raw)
        _encode_varint(k_idx, tags_buf)
        _encode_varint(v_idx, tags_buf)

    feat_buf = bytearray()
    if feat_id >= 0:
        feat_buf.append(0x08)
        _encode_varint(feat_id, feat_buf)
    if tags_buf:
        feat_buf.append(0x12)
        _encode_varint(len(tags_buf), feat_buf)
        feat_buf.extend(tags_buf)
    feat_buf.extend(b"\x18\x03")
    feat_buf.append(0x22)
    _encode_varint(len(geom_buf), feat_buf)
    feat_buf.extend(geom_buf)
    return feat_buf


def _encode_mvt_tile(
    features: list[tuple[int, dict[str, Any], list[list[list[tuple[int, int]]]]]],
    layer_name: str = "soil",
    extent: int = TILE_EXTENT,
) -> bytes:
    """Serialize vector features directly into MVT v2 protobuf wire bytes."""
    if not features:
        return _EMPTY_TILE_BYTES

    key_indices: dict[str, int] = {}
    keys: list[str] = []
    val_indices: dict[tuple[type, Any], int] = {}
    encoded_values: list[bytes] = []

    layer_buf = bytearray()
    name_bytes = layer_name.encode("utf-8")
    layer_buf.append(0x0A)
    _encode_varint(len(name_bytes), layer_buf)
    layer_buf.extend(name_bytes)

    for feat_id, props, polygons in features:
        feat_buf = _encode_mvt_feature(
            feat_id, props, polygons, key_indices, keys, val_indices, encoded_values
        )
        layer_buf.append(0x12)
        _encode_varint(len(feat_buf), layer_buf)
        layer_buf.extend(feat_buf)

    for prop_key in keys:
        k_bytes = prop_key.encode("utf-8")
        layer_buf.append(0x1A)
        _encode_varint(len(k_bytes), layer_buf)
        layer_buf.extend(k_bytes)

    for v_raw in encoded_values:
        layer_buf.append(0x22)
        _encode_varint(len(v_raw), layer_buf)
        layer_buf.extend(v_raw)

    layer_buf.append(0x28)
    _encode_varint(extent, layer_buf)
    layer_buf.extend(b"\x78\x02")

    tile_buf = bytearray()
    tile_buf.append(0x1A)
    _encode_varint(len(layer_buf), tile_buf)
    tile_buf.extend(layer_buf)
    return bytes(tile_buf)


def _collect_smu_props(
    smu_id: int, active_caches: list[tuple[str, dict[int, Any]]]
) -> dict[str, Any] | None:
    """Gather exact MVT property dictionary for a single SMU, or None if filtered."""
    if not active_caches:
        return {"smu_id": smu_id}
    props: dict[str, Any] = {"smu_id": smu_id}
    has_value = False
    for prop_name, layer_cache in active_caches:
        val = layer_cache.get(smu_id)
        if val is not None:
            props[prop_name] = val
            has_value = True
    return props if has_value else None


def _quantize_overview_value(prop_name: str, val: Any) -> Any:
    """Quantize continuous float values subtly at overview zooms for dense merging."""
    step = _OVERVIEW_QUANT_STEPS.get(prop_name)
    if step is None or not isinstance(val, (int, float)) or isinstance(val, bool):
        return val
    return round(round(float(val) / step) * step, 4)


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
    """Use crisp 512x512 overview grids (z<=3) and 256x256 detail grids (z>=4)."""
    return _OVERVIEW_512_SIZE if z <= _OVERVIEW_512_MAX_ZOOM else GRID_SIZE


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

    def __init__(
        self,
        bil_path: Path | str,
        db_path: Path | str,
        bilz_reader: BILZReader | None = None,
    ) -> None:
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
        self._owns_bilz_reader = True
        self._bil_file: Any = None
        self._bil_fd: int | None = None
        self._overview_smu_cache: OrderedDict[tuple[int, int, int], Any] = OrderedDict()
        self._overview_smu_max = 16

        if bilz_reader is not None or self.bil_path.suffix.lower() == ".bilz":
            self._init_bilz_source(bilz_reader)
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

    def _init_bilz_source(self, bilz_reader: BILZReader | None) -> None:
        """Bind an existing or new `.bilz` reader and populate raster geometry."""
        if bilz_reader is not None:
            reader = bilz_reader
            self._owns_bilz_reader = False
        else:
            reader = BILZReader(self.bil_path)
            self._owns_bilz_reader = True
        self._bilz_reader = reader
        self.ncols = reader.ncols
        self.nrows = reader.nrows
        self.xdim = reader.xdim
        self.ydim = reader.ydim
        self.nodata = reader.nodata
        self.min_lon = reader.min_lon
        self.max_lat = reader.max_lat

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
        with self._lock:
            self._overview_smu_cache.clear()
        if self._bilz_reader is not None and self._owns_bilz_reader:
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
            rows_map = self._bilz_reader.get_rows(unique_rows)
            for r, full_row in rows_map.items():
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
            and self.nrows >= n_rows
            and self.ncols >= n_cols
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

        row_offsets, rel_cols, col_min, row_width, unique_row_set = (
            self._compute_stencil_plan(rows, cols)
        )
        row_buffers = self._read_tile_rows(sorted(unique_row_set), col_min, row_width)
        return self._extract_smu_rects_stencil(
            row_offsets, rel_cols, row_width * 2, row_buffers
        )

    def _compute_stencil_plan(
        self, rows: Sequence[int], cols: Sequence[int]
    ) -> tuple[
        list[tuple[int, int, int]],
        list[tuple[int, int, int]],
        int,
        int,
        set[int],
    ]:
        """Compute 3x3 overview stencil offsets for tile rows and columns."""
        n_rows = len(rows)
        n_cols = len(cols)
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
        return row_offsets, rel_cols, col_min, row_width, unique_row_set

    def _load_tile_grid_direct_np(
        self, rows: Sequence[int], cols: Sequence[int]
    ) -> Any:
        """Populate tile SMU uint16 array via direct vectorized NumPy sampling."""
        n_rows = len(rows)
        n_cols = len(cols)
        cols_np = np.asarray(cols, dtype=np.int32)
        rows_np = np.asarray(rows, dtype=np.int32)
        u_rows, inv_rows = np.unique(rows_np, return_inverse=True)
        col_min, col_max = int(cols_np.min()), int(cols_np.max())
        row_width = col_max - col_min + 1
        row_buffers = self._read_tile_rows(u_rows.tolist(), col_min, row_width)
        if not row_buffers:
            return np.zeros((n_rows, n_cols), dtype=np.uint16)

        min_buf_len = row_width * 2
        rel_c = cols_np - col_min
        sampled_u = np.zeros((len(u_rows), n_cols), dtype=np.uint16)
        for idx, r_idx in enumerate(u_rows.tolist()):
            buf = row_buffers.get(r_idx)
            if buf and len(buf) >= min_buf_len:
                sampled_u[idx] = np.frombuffer(buf, dtype="<u2", count=row_width)[rel_c]

        grid_u = sampled_u[inv_rows]
        if self.nodata not in (0,):
            grid_u[grid_u == self.nodata] = 0
        return grid_u

    def _load_tile_grid_stencil_np(
        self, rows: Sequence[int], cols: Sequence[int]
    ) -> Any:
        """Populate overview SMU uint16 array with vectorized 3x3 modal stencil."""
        n_rows = len(rows)
        n_cols = len(cols)
        row_offsets, rel_cols, col_min, row_width, unique_row_set = (
            self._compute_stencil_plan(rows, cols)
        )
        row_buffers = self._read_tile_rows(sorted(unique_row_set), col_min, row_width)
        if not row_buffers:
            return np.zeros((n_rows, n_cols), dtype=np.uint16)

        rm_idx = np.array([t[0] for t in row_offsets], dtype=np.int32)
        r0_idx = np.array([t[1] for t in row_offsets], dtype=np.int32)
        rp_idx = np.array([t[2] for t in row_offsets], dtype=np.int32)
        u_rows, inv_all = np.unique(
            np.concatenate([rm_idx, r0_idx, rp_idx]), return_inverse=True
        )
        inv_m = inv_all[:n_rows]
        inv_0 = inv_all[n_rows : 2 * n_rows]
        inv_p = inv_all[2 * n_rows :]

        rel_all = np.concatenate(
            [
                np.array([c[0] for c in rel_cols], dtype=np.int32),
                np.array([c[1] for c in rel_cols], dtype=np.int32),
                np.array([c[2] for c in rel_cols], dtype=np.int32),
            ]
        )
        min_buf_len = row_width * 2
        u_buf = np.zeros((len(u_rows), 3 * n_cols), dtype=np.uint16)
        for idx, r_idx in enumerate(u_rows.tolist()):
            buf = row_buffers.get(r_idx)
            if buf and len(buf) >= min_buf_len:
                u_buf[idx] = np.frombuffer(buf, dtype="<u2", count=row_width)[rel_all]

        center = u_buf[inv_0, n_cols : 2 * n_cols]
        stack = np.stack(
            [
                u_buf[inv_m, :n_cols],
                u_buf[inv_m, n_cols : 2 * n_cols],
                u_buf[inv_m, 2 * n_cols :],
                u_buf[inv_0, :n_cols],
                center,
                u_buf[inv_0, 2 * n_cols :],
                u_buf[inv_p, :n_cols],
                u_buf[inv_p, n_cols : 2 * n_cols],
                u_buf[inv_p, 2 * n_cols :],
            ],
            axis=0,
        )
        uniform = (stack == stack[4:5]).all(axis=0)
        out = center.copy()
        out[uniform & ((out == 0) | (out == self.nodata))] = 0

        rs, cs = np.nonzero(~uniform)
        if len(rs):
            vals = stack[:, rs, cs].T
            valid = (vals != 0) & (vals != self.nodata)
            keep = valid.sum(axis=1) >= _STENCIL_MIN_LAND_VOTES
            out[rs[~keep], cs[~keep]] = 0
            if np.any(keep):
                vk = vals[keep]
                v_mask = valid[keep]
                cnts = ((vk[:, :, None] == vk[:, None, :]) & v_mask[:, None, :]).sum(
                    axis=2
                )
                scores = cnts * 2
                scores[:, 4] += 1
                scores[~v_mask] = -1
                out[rs[keep], cs[keep]] = vk[np.arange(len(vk)), scores.argmax(axis=1)]

        if self.nodata != 0:
            out[out == self.nodata] = 0
        return out

    def _load_tile_grid_np(self, z: int, x: int, y: int) -> Any:
        """Read raster rows directly into an `n_rows x n_cols` uint16 SMU array."""
        cache_key = (z, x, y) if z <= _OVERVIEW_512_MAX_ZOOM else None
        if cache_key is not None:
            with self._lock:
                cached = self._overview_smu_cache.get(cache_key)
                if cached is not None:
                    self._overview_smu_cache.move_to_end(cache_key)
                    return cached

        cols, rows = self._compute_tile_grid_cached(z, x, y)
        use_stencil = (
            z <= _MID_ZOOM_128_MAX
            and self.nrows >= GRID_SIZE
            and self.ncols >= GRID_SIZE
        )
        grid = (
            self._load_tile_grid_stencil_np(rows, cols)
            if use_stencil
            else self._load_tile_grid_direct_np(rows, cols)
        )
        if cache_key is not None:
            with self._lock:
                self._overview_smu_cache[cache_key] = grid
                self._overview_smu_cache.move_to_end(cache_key)
                while len(self._overview_smu_cache) > self._overview_smu_max:
                    self._overview_smu_cache.popitem(last=False)
        return grid

    def tile_has_land(self, z: int, x: int, y: int) -> bool:
        """Return True if the raster tile (z, x, y) contains at least one land SMU."""
        return bool(np.any(self._load_tile_grid_np(z, x, y)))

    @staticmethod
    def _build_grid_groups_np(
        smu_grid: Any,
        z: int,
        caches: dict[str, dict[int, Any]],
    ) -> tuple[Any, dict[int, tuple[int, dict[str, Any]]]]:
        """Map an SMU uint16 grid into int32 group IDs and feature metadata."""
        distinct_smus = [int(s) for s in np.unique(smu_grid).tolist() if s > 0]
        if not distinct_smus:
            return None, {}

        active_caches = [
            (prop_name, cache)
            for prop_name, cache_key in _PROP_CACHE_MAPPING
            if (cache := caches.get(cache_key)) is not None
        ]
        use_overview_merge = (
            z <= _OVERVIEW_QUANT_MAX_ZOOM
            and len(active_caches) == 1
            and len(distinct_smus) > _OVERVIEW_DENSE_SMU_THRESHOLD
        )

        lut = np.full(_UINT16_LUT_SIZE, -1, dtype=np.int32)
        group_meta: dict[int, tuple[int, dict[str, Any]]] = {}
        if use_overview_merge:
            prop_name, layer_cache = active_caches[0]
            val_to_gid: dict[Any, int] = {}
            for smu_id in distinct_smus:
                val = layer_cache.get(smu_id)
                if val is None:
                    continue
                val_q = _quantize_overview_value(prop_name, val)
                val_key = (type(val_q), val_q)
                gid = val_to_gid.get(val_key)
                if gid is None:
                    gid = len(group_meta)
                    val_to_gid[val_key] = gid
                    group_meta[gid] = (smu_id, {"smu_id": smu_id, prop_name: val_q})
                lut[smu_id] = gid
        else:
            for smu_id in distinct_smus:
                props = _collect_smu_props(smu_id, active_caches)
                if props is None:
                    continue
                lut[smu_id] = smu_id
                group_meta[smu_id] = (smu_id, props)

        if not group_meta:
            return None, {}
        return lut[smu_grid], group_meta

    def generate_tile(
        self, z: int, x: int, y: int, caches: dict[str, dict[int, Any]]
    ) -> bytes:
        """Render a soil property MVT for z/x/y at 512px overview / 256px detail."""
        smu_grid = self._load_tile_grid_np(z, x, y)
        gid_grid, group_meta = self._build_grid_groups_np(smu_grid, z, caches)
        if not group_meta or gid_grid is None:
            return _EMPTY_TILE_BYTES

        n_rows, n_cols = gid_grid.shape
        cell_step = TILE_EXTENT // n_rows
        polys_by_gid = _trace_grid_polygons(gid_grid, n_rows, n_cols, cell_step)
        if not polys_by_gid:
            return _EMPTY_TILE_BYTES

        encoded_features = [
            (group_meta[gid][0], group_meta[gid][1], polys)
            for gid, polys in polys_by_gid.items()
        ]
        return _encode_mvt_tile(encoded_features)
