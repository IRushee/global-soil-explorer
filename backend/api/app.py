"""Main FastAPI Application entrypoint and lifecycle configuration."""

import os
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

from backend.api.exceptions import register_exception_handlers
from backend.api.routers import health, soil, study_area, tiles
from backend.application.service import ApplicationService
from backend.processing.generate import ensure_sqlite_indexes
from backend.processing.tile_generator import TileGenerator
from backend.repository.sqlite_repository import SQLiteSoilObservationRepository
from backend.spatial.compressed_raster import (
    build_bilz_from_raster,
    find_compressed_raster_in_dir,
)
from backend.spatial.raster_lookup import BILRasterSpatialLookupService

# Resolve standard repository and dataset paths relative to project root
PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
DEFAULT_BIL_PATH = PROJECT_ROOT / "data" / "raw" / "hwsd" / "HWSD2.bil"
DEFAULT_HDR_PATH = PROJECT_ROOT / "data" / "raw" / "hwsd" / "HWSD2.hdr"
DEFAULT_DB_PATH = PROJECT_ROOT / "data" / "output" / "hwsd.db"
DEFAULT_BILZ_PATH = PROJECT_ROOT / "data" / "output" / "HWSD2.bilz"


def _resolve_raster_path(
    bil_path: Path, hdr_path: Path, db_path: Path
) -> Path:
    """Resolve runtime raster path, preferring compact .bilz or streaming from zip."""
    if bil_path.exists():
        return bil_path

    for candidate in (
        DEFAULT_BILZ_PATH,
        db_path.parent / "HWSD2.bilz",
        db_path.parent / "hwsd.bilz",
        PROJECT_ROOT / "data" / "processed" / "HWSD2.bilz",
    ):
        if candidate.exists():
            return candidate

    compressed = find_compressed_raster_in_dir(bil_path.parent)
    if compressed is not None:
        if compressed.suffix.lower() == ".bilz":
            return compressed
        if hdr_path.exists():
            target_bilz = db_path.parent / "HWSD2.bilz"
            return build_bilz_from_raster(compressed, hdr_path, target_bilz)

    return bil_path


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    """Manage application-level service lifecycles (startup & cleanup)."""
    bil_path = Path(os.getenv("HWSD_BIL_PATH", DEFAULT_BIL_PATH))
    hdr_path = Path(os.getenv("HWSD_HDR_PATH", DEFAULT_HDR_PATH))
    db_path = Path(os.getenv("HWSD_DB_PATH", DEFAULT_DB_PATH))

    ensure_sqlite_indexes(db_path)
    runtime_raster_path = _resolve_raster_path(bil_path, hdr_path, db_path)

    spatial_lookup = BILRasterSpatialLookupService(
        runtime_raster_path, hdr_path, cache_dir=db_path.parent
    )
    repository = SQLiteSoilObservationRepository(db_path)
    app_service = ApplicationService(spatial_lookup, repository)
    tile_generator = TileGenerator(runtime_raster_path, db_path)

    app.state.spatial_lookup = spatial_lookup
    app.state.repository = repository
    app.state.application_service = app_service
    app.state.tile_generator = tile_generator
    app.state.tile_caches = {}

    yield

    for resource in (spatial_lookup, repository, tile_generator):
        try:
            resource.close()
        except Exception:
            pass


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    """Attach standard HTTP security headers to all API responses."""

    async def dispatch(self, request: Request, call_next: Any) -> Response:
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["X-XSS-Protection"] = "1; mode=block"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        return response


def create_app() -> FastAPI:
    """Construct and configure the FastAPI application instance."""
    app = FastAPI(
        title="Global Soil Explorer API",
        description=(
            "REST API exposing Harmonized World Soil Database (HWSD) v2.0 "
            "dataset spatial lookup and database queries."
        ),
        version="0.1.0",
        lifespan=lifespan,
    )

    cors_origins_raw = os.getenv(
        "ALLOWED_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173"
    )
    allowed_origins = [o.strip() for o in cors_origins_raw.split(",") if o.strip()]
    allow_credentials = "*" not in allowed_origins

    app.add_middleware(
        CORSMiddleware,
        allow_origins=allowed_origins,
        allow_credentials=allow_credentials,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["*"],
    )
    app.add_middleware(GZipMiddleware, minimum_size=500, compresslevel=6)
    app.add_middleware(SecurityHeadersMiddleware)

    register_exception_handlers(app)

    # Mount API routers under version prefix
    app.include_router(health.router, prefix="/v1")
    app.include_router(soil.router, prefix="/v1")
    app.include_router(tiles.router, prefix="/v1")
    app.include_router(study_area.router, prefix="/v1")

    # Mount unversioned API routers for backward compatibility aliases
    app.include_router(health.router)
    app.include_router(soil.router)
    app.include_router(tiles.router)
    app.include_router(study_area.router)

    return app


app = create_app()
