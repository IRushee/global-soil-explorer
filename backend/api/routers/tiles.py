"""FastAPI router for serving geographic soil property map vector tiles (MVT)."""

import hashlib
import logging
import threading
from collections import OrderedDict
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response

logger = logging.getLogger(__name__)

router = APIRouter()

MIN_ZOOM = 0
MAX_ZOOM = 18
VALID_HORIZONS = {"D1", "D2", "D3", "D4", "D5", "D6", "D7"}
_MAX_TILE_CACHE_SIZE = 4096

_TILE_CACHE_LOCK = threading.Lock()
_LAYER_CACHE_LOCK = threading.Lock()
_TILE_MEMORY_CACHE: OrderedDict[str, tuple[bytes, str]] = OrderedDict()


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
    cache_key = f"v2_{layer_id}:{norm_horizon}:{z}:{x}:{y}"

    with _TILE_CACHE_LOCK:
        cached_entry = _TILE_MEMORY_CACHE.get(cache_key)
        if cached_entry is not None:
            _TILE_MEMORY_CACHE.move_to_end(cache_key)

    if cached_entry is not None:
        tile_mvt, etag = cached_entry
    else:
        store_key = f"{layer_id}_{norm_horizon}"
        layer_cache = _get_or_load_layer_cache(
            tile_generator, tile_caches, store_key, layer_id, norm_horizon
        )

        try:
            tile_mvt = tile_generator.generate_tile(
                z, x, y, {layer_id: layer_cache}
            )
            etag = f'"v2_{hashlib.md5(tile_mvt).hexdigest()}"'
            with _TILE_CACHE_LOCK:
                _TILE_MEMORY_CACHE[cache_key] = (tile_mvt, etag)
                _TILE_MEMORY_CACHE.move_to_end(cache_key)
                while len(_TILE_MEMORY_CACHE) > _MAX_TILE_CACHE_SIZE:
                    _TILE_MEMORY_CACHE.popitem(last=False)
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

    if_none_match = request.headers.get("if-none-match")
    if if_none_match and if_none_match == etag:
        return Response(
            status_code=304,
            headers={
                "ETag": etag,
                "Cache-Control": "public, max-age=86400, s-maxage=86400",
            },
        )

    return Response(
        content=tile_mvt,
        media_type="application/x-protobuf",
        headers={
            "Cache-Control": "public, max-age=86400, s-maxage=86400",
            "ETag": etag,
        },
    )
