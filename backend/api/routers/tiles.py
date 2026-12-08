"""FastAPI router for serving geographic soil property map vector tiles (MVT)."""

import hashlib
import logging
import threading
from collections import OrderedDict
from typing import Any
from weakref import WeakKeyDictionary

from fastapi import APIRouter, HTTPException, Request, Response

from backend.processing.tile_generator import _EMPTY_TILE_BYTES, _EMPTY_TILE_ETAG

logger = logging.getLogger(__name__)

router = APIRouter()

MIN_ZOOM = 0
MAX_ZOOM = 18
VALID_HORIZONS = {"D1", "D2", "D3", "D4", "D5", "D6", "D7"}
_MAX_TILE_CACHE_SIZE = 4096
_MAX_EMPTY_COORDS_SIZE = 16384
_CACHE_CONTROL = (
    "public, max-age=86400, s-maxage=604800, stale-while-revalidate=604800"
)

_TILE_CACHE_LOCK = threading.Lock()
_LAYER_CACHE_LOCK = threading.Lock()
_INFLIGHT_TILE_EVENTS: dict[tuple[int, str], threading.Event] = {}
_TILE_MEMORY_CACHE: OrderedDict[str, tuple[bytes, str]] = OrderedDict()
_EMPTY_COORDS_FALLBACK: OrderedDict[tuple[int, int, int], None] = OrderedDict()
_GENERATOR_CACHES: WeakKeyDictionary[
    Any,
    tuple[
        OrderedDict[str, tuple[bytes, str]],
        OrderedDict[tuple[int, int, int], None],
    ],
] = WeakKeyDictionary()


def _get_generator_caches(
    tile_generator: Any,
) -> tuple[
    OrderedDict[str, tuple[bytes, str]],
    OrderedDict[tuple[int, int, int], None],
]:
    """Return (tile_cache, empty_coords) scoped to a tile_generator instance."""
    try:
        caches = _GENERATOR_CACHES.get(tile_generator)
        if caches is None:
            caches = (OrderedDict(), OrderedDict())
            _GENERATOR_CACHES[tile_generator] = caches
        return caches
    except TypeError:
        return _TILE_MEMORY_CACHE, _EMPTY_COORDS_FALLBACK


def _get_or_load_layer_cache(
    tile_generator: Any,
    tile_caches: dict[str, dict[int, Any]],
    store_key: str,
    layer_id: str,
    norm_horizon: str,
) -> dict[int, Any]:
    """Return cached SMU property mapping, loading from SQLite under lock on miss."""
    cached = tile_caches.get(store_key)
    if cached is not None:
        return cached
    with _LAYER_CACHE_LOCK:
        cached = tile_caches.get(store_key)
        if cached is not None:
            return cached
        try:
            loaded: dict[int, Any] = tile_generator.load_layer_cache(
                layer_id, norm_horizon
            )
            tile_caches[store_key] = loaded
            return loaded
        except Exception as e:
            logger.error(
                "Failed to load soil property mapping '%s': %s",
                store_key,
                e,
                exc_info=True,
            )
            raise HTTPException(
                status_code=500,
                detail="Internal server error loading tile dataset mapping.",
            )


def _render_and_cache_tile(  # noqa: PLR0913
    tile_generator: Any,
    tile_caches: dict[str, dict[int, Any]],
    layer_id: str,
    norm_horizon: str,
    z: int,
    x: int,
    y: int,
    cache_key: str,
) -> tuple[bytes, str]:
    """Load layer mapping, render MVT tile, and populate tile or empty-coord cache."""
    inflight_key = (id(tile_generator), cache_key)
    while True:
        with _TILE_CACHE_LOCK:
            tile_cache, empty_coords = _get_generator_caches(tile_generator)
            if (z, x, y) in empty_coords:
                return _EMPTY_TILE_BYTES, _EMPTY_TILE_ETAG
            cached_entry = tile_cache.get(cache_key)
            if cached_entry is not None:
                tile_cache.move_to_end(cache_key)
                return cached_entry
            wait_event = _INFLIGHT_TILE_EVENTS.get(inflight_key)
            if wait_event is None:
                owner_event = threading.Event()
                _INFLIGHT_TILE_EVENTS[inflight_key] = owner_event
                break
        wait_event.wait(timeout=15.0)

    try:
        store_key = f"{layer_id}_{norm_horizon}"
        layer_cache = _get_or_load_layer_cache(
            tile_generator, tile_caches, store_key, layer_id, norm_horizon
        )

        try:
            tile_mvt: bytes = tile_generator.generate_tile(
                z, x, y, {layer_id: layer_cache}
            )
        except Exception as e:
            logger.error(
                "Failed to render vector tile (%s, %s, %s): %s",
                z,
                x,
                y,
                e,
                exc_info=True,
            )
            raise HTTPException(
                status_code=500, detail="Internal server error rendering vector tile."
            )

        if tile_mvt == _EMPTY_TILE_BYTES:
            has_land = bool(
                getattr(tile_generator, "tile_has_land", lambda *_: False)(z, x, y)
            )
            if not has_land:
                empty_coord = (z, x, y)
                with _TILE_CACHE_LOCK:
                    _, empty_coords = _get_generator_caches(tile_generator)
                    empty_coords[empty_coord] = None
                    empty_coords.move_to_end(empty_coord)
                    while len(empty_coords) > _MAX_EMPTY_COORDS_SIZE:
                        empty_coords.popitem(last=False)
                return _EMPTY_TILE_BYTES, _EMPTY_TILE_ETAG
            etag = _EMPTY_TILE_ETAG
        else:
            etag = f'"v2_{hashlib.md5(tile_mvt).hexdigest()}"'

        with _TILE_CACHE_LOCK:
            tile_cache, _ = _get_generator_caches(tile_generator)
            tile_cache[cache_key] = (tile_mvt, etag)
            tile_cache.move_to_end(cache_key)
            while len(tile_cache) > _MAX_TILE_CACHE_SIZE:
                tile_cache.popitem(last=False)
        return tile_mvt, etag
    finally:
        with _TILE_CACHE_LOCK:
            done_event = _INFLIGHT_TILE_EVENTS.pop(inflight_key, None)
            if done_event is not None:
                done_event.set()


@router.get("/tiles/{layer_id}/{z}/{x}/{y}.mvt")
@router.get("/tiles/world/{layer_id}/{z}/{x}/{y}.mvt")
def get_tile(  # noqa: PLR0913
    layer_id: str, z: int, x: int, y: int, request: Request, horizon: str = "D1"
) -> Response:
    """Fetch a rendered soil property map vector tile (MVT) protobuf.

    Args:
        layer_id: The identifier of the active soil property layer.
        z: Tile zoom level.
        x: Tile x coordinate.
        y: Tile y coordinate.
        request: FastAPI Request instance.
        horizon: Soil depth horizon (D1..D7). Defaults to D1 (0-20cm).
    """
    tile_generator = getattr(request.app.state, "tile_generator", None)
    tile_caches = getattr(request.app.state, "tile_caches", None)

    if not tile_generator or tile_caches is None:
        raise HTTPException(
            status_code=500, detail="Tile service is not initialized."
        )

    if layer_id not in tile_generator.columns:
        raise HTTPException(
            status_code=404, detail=f"Layer style '{layer_id}' not found."
        )

    if z < MIN_ZOOM or z > MAX_ZOOM:
        raise HTTPException(status_code=400, detail="Zoom level out of bounds.")
    limit = 1 << z
    if x < 0 or x >= limit or y < 0 or y >= limit:
        raise HTTPException(
            status_code=400, detail="Tile coordinates out of bounds."
        )

    horizon_upper = horizon.upper()
    norm_horizon = horizon_upper if horizon_upper in VALID_HORIZONS else "D1"
    empty_coord = (z, x, y)
    cache_key = f"v3_{layer_id}:{norm_horizon}:{z}:{x}:{y}"

    tile_mvt: bytes | None = None
    etag = ""

    with _TILE_CACHE_LOCK:
        tile_cache, empty_coords = _get_generator_caches(tile_generator)
        if empty_coord in empty_coords:
            empty_coords.move_to_end(empty_coord)
            tile_mvt, etag = _EMPTY_TILE_BYTES, _EMPTY_TILE_ETAG
        else:
            cached_entry = tile_cache.get(cache_key)
            if cached_entry is not None:
                tile_cache.move_to_end(cache_key)
                tile_mvt, etag = cached_entry

    if tile_mvt is None:
        tile_mvt, etag = _render_and_cache_tile(
            tile_generator, tile_caches, layer_id, norm_horizon, z, x, y, cache_key
        )

    if_none_match = request.headers.get("if-none-match")
    if if_none_match and if_none_match == etag:
        return Response(
            status_code=304,
            headers={"ETag": etag, "Cache-Control": _CACHE_CONTROL},
        )

    return Response(
        content=tile_mvt,
        media_type="application/x-protobuf",
        headers={"Cache-Control": _CACHE_CONTROL, "ETag": etag},
    )
