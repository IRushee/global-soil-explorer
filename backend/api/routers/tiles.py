"""FastAPI router for serving geographic soil property map vector tiles (MVT)."""

from fastapi import APIRouter, HTTPException, Request, Response

router = APIRouter()

MIN_ZOOM = 0
MAX_ZOOM = 18


@router.get("/tiles/{layer_id}/{z}/{x}/{y}.mvt")
@router.get("/tiles/world/{layer_id}/{z}/{x}/{y}.mvt")
async def get_tile(
    layer_id: str, z: int, x: int, y: int, request: Request
) -> Response:
    """Fetch a rendered soil property map vector tile (MVT) protobuf.

    Args:
        layer_id: The identifier of the active soil property layer.
        z: Tile zoom level.
        x: Tile x coordinate.
        y: Tile y coordinate.
        request: FastAPI Request instance.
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

    # Validate zoom levels and coordinate ranges to prevent index overflows
    if z < MIN_ZOOM or z > MAX_ZOOM:
        raise HTTPException(status_code=400, detail="Zoom level out of bounds.")
    limit = 1 << z
    if x < 0 or x >= limit or y < 0 or y >= limit:
        raise HTTPException(
            status_code=400, detail="Tile coordinates out of bounds."
        )

    # Ensure all layers are pre-loaded into the caching store
    for key in tile_generator.columns:
        if key not in tile_caches:
            try:
                tile_caches[key] = tile_generator.load_layer_cache(key)
            except Exception as e:
                raise HTTPException(
                    status_code=500,
                    detail=f"Failed to load soil property mapping '{key}': {e}",
                )

    try:
        # Generate the binary MVT protobuf payload
        tile_mvt = tile_generator.generate_tile(z, x, y, tile_caches)
        # Vector tiles use the application/x-protobuf MIME type standard
        return Response(content=tile_mvt, media_type="application/x-protobuf")
    except Exception as e:
        raise HTTPException(
            status_code=500, detail=f"Failed to render vector tile: {e}"
        )
