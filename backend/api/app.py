"""Main FastAPI Application entrypoint and lifecycle configuration."""

import os
import shutil
import threading
import urllib.request
from collections.abc import AsyncGenerator
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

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
DEFAULT_RELEASE_BASE_URL = (
    "https://github.com/IRushee/global-soil-explorer/releases/download/v1.0.0-data"
)

_INIT_LOCK = threading.Lock()


def _download_asset(url: str, dest: Path) -> Path:
    """Download a runtime asset atomically into dest if not already present."""
    if dest.exists() and dest.stat().st_size > 0:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = dest.with_suffix(dest.suffix + ".tmp")
    with urllib.request.urlopen(url, timeout=60) as resp, open(tmp_path, "wb") as out:
        shutil.copyfileobj(resp, out)
    tmp_path.replace(dest)
    return dest


def _bootstrap_remote_data(
    raster_path: Path, hdr_path: Path, db_path: Path
) -> tuple[Path, Path, Path]:
    """Fetch compact runtime assets to cache dir in serverless deployments."""
    if os.getenv("HWSD_ALLOW_REMOTE_DATA", "") != "1":
        return raster_path, hdr_path, db_path

    cache_dir = Path(os.getenv("HWSD_CACHE_DIR", "/tmp/hwsd"))
    base_url = os.getenv("HWSD_DATA_RELEASE_BASE_URL", DEFAULT_RELEASE_BASE_URL).rstrip(
        "/"
    )

    jobs: list[tuple[str, Path]] = []
    target_raster = raster_path if raster_path.exists() else cache_dir / "HWSD2.bilz"
    target_hdr = hdr_path if hdr_path.exists() else cache_dir / "HWSD2.hdr"
    target_db = db_path if db_path.exists() else cache_dir / "hwsd.db"

    if not target_raster.exists():
        jobs.append((f"{base_url}/HWSD2.bilz", target_raster))
    if not target_hdr.exists():
        jobs.append((f"{base_url}/HWSD2.hdr", target_hdr))
    if not target_db.exists():
        jobs.append((f"{base_url}/hwsd.db", target_db))

    if jobs:
        with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
            list(pool.map(lambda item: _download_asset(item[0], item[1]), jobs))

    return target_raster, target_hdr, target_db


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


def _ensure_services_initialized(app: FastAPI) -> None:
    """Initialize spatial lookup, repository, and tile services once per app."""
    if getattr(app.state, "_initialized", False):
        return
    with _INIT_LOCK:
        if getattr(app.state, "_initialized", False):
            return

        bil_path = Path(os.getenv("HWSD_BIL_PATH", DEFAULT_BIL_PATH))
        hdr_path = Path(os.getenv("HWSD_HDR_PATH", DEFAULT_HDR_PATH))
        db_path = Path(os.getenv("HWSD_DB_PATH", DEFAULT_DB_PATH))

        runtime_raster_path = _resolve_raster_path(bil_path, hdr_path, db_path)
        runtime_raster_path, hdr_path, db_path = _bootstrap_remote_data(
            runtime_raster_path, hdr_path, db_path
        )

        ensure_sqlite_indexes(db_path)

        spatial_lookup = BILRasterSpatialLookupService(
            runtime_raster_path, hdr_path, cache_dir=db_path.parent
        )
        repository = SQLiteSoilObservationRepository(db_path)
        app_service = ApplicationService(spatial_lookup, repository)
        tile_generator = TileGenerator(
            runtime_raster_path,
            db_path,
            bilz_reader=spatial_lookup._bilz_reader,
        )

        app.state.spatial_lookup = spatial_lookup
        app.state.repository = repository
        app.state.application_service = app_service
        app.state.tile_generator = tile_generator
        app.state.tile_caches = {}
        app.state._initialized = True


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    """Manage application-level service lifecycles (startup & cleanup)."""
    _ensure_services_initialized(app)
    yield
    for attr in ("spatial_lookup", "repository", "tile_generator"):
        resource = getattr(app.state, attr, None)
        if resource is not None:
            try:
                resource.close()
            except Exception:
                pass
    app.state._initialized = False


_SECURITY_HEADERS: tuple[tuple[str, str], ...] = (
    ("X-Content-Type-Options", "nosniff"),
    ("X-Frame-Options", "DENY"),
    ("X-XSS-Protection", "1; mode=block"),
    ("Referrer-Policy", "strict-origin-when-cross-origin"),
    ("Permissions-Policy", "camera=(), microphone=(), geolocation=()"),
)


class SecurityHeadersMiddleware:
    """Attach HTTP security headers via pure ASGI without buffering response bodies."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        app_instance = scope.get("app")
        if app_instance is not None and not getattr(
            app_instance.state, "_initialized", False
        ):
            _ensure_services_initialized(app_instance)

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                for key, value in _SECURITY_HEADERS:
                    headers[key] = value
            await send(message)

        await self.app(scope, receive, send_with_headers)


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

    app.add_middleware(
        CORSMiddleware,
        allow_origins=allowed_origins,
        allow_credentials=False,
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
