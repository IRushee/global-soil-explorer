"""FastAPI router for StudyArea management and zonal statistics execution."""

import math
import threading
from collections import OrderedDict
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from backend.api.dependencies import get_application_service
from backend.application.service import ApplicationService
from backend.application.zonal_statistics import ZonalStatisticsService
from backend.domain.value_objects.coordinate import (
    MAX_LATITUDE,
    MAX_LONGITUDE,
    MIN_LATITUDE,
    MIN_LONGITUDE,
)
from backend.domain.value_objects.study_area import (
    AdministrativeStudyArea,
    BoundingBoxStudyArea,
    PolygonStudyArea,
    StudyArea,
)

router = APIRouter()

_MAX_POLYGON_VERTICES = 500
_MIN_POLYGON_VERTICES = 3
_DEFAULT_CELL_SIZE_DEG = 0.5
_MIN_POLYGON_CELL_DEG = 0.02

# Registry of pre-configured StudyAreas
STUDY_AREA_REGISTRY: dict[str, StudyArea] = {
    "world": BoundingBoxStudyArea(
        id="world",
        name="Global HWSD Grid",
        min_lat=-90.0,
        min_lon=-180.0,
        max_lat=90.0,
        max_lon=180.0,
    ),
    "india": AdministrativeStudyArea(
        id="india",
        name="India Regional Grid",
        iso_code="IND",
        min_lat=6.7,
        min_lon=68.1,
        max_lat=35.5,
        max_lon=97.4,
    ),
    "europe": BoundingBoxStudyArea(
        id="europe",
        name="Central Europe Region",
        min_lat=35.0,
        min_lon=-10.0,
        max_lat=70.0,
        max_lon=30.0,
    ),
}


class ZonalStatsRequest(BaseModel):
    """Request payload for computing zonal statistics over a StudyArea or polygon."""

    study_area_id: str | None = Field(
        None, description="Registered StudyArea ID (e.g. 'world', 'india', 'europe')"
    )
    polygon_coordinates: list[tuple[float, float]] | None = Field(
        None,
        description="Custom AOI polygon vertices as (latitude, longitude) pairs.",
    )
    property_name: str = Field(
        "ph",
        description="Target soil property attribute (e.g. 'ph', 'organic_carbon')",
    )
    depth_layer: str = Field(
        "D1", description="Horizon depth layer identifier ('D1' through 'D7')"
    )


def _resolve_target_area(req: ZonalStatsRequest) -> tuple[StudyArea, Any, float]:
    """Validate StudyArea vs polygon payload and return (area, cache_tag, step_deg)."""
    if req.polygon_coordinates is not None:
        raw_pts = req.polygon_coordinates
        if len(raw_pts) < _MIN_POLYGON_VERTICES or len(raw_pts) > _MAX_POLYGON_VERTICES:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"polygon_coordinates must have {_MIN_POLYGON_VERTICES}"
                    f"–{_MAX_POLYGON_VERTICES} vertices."
                ),
            )
        vertices: list[tuple[float, float]] = []
        for lat, lon in raw_pts:
            if (
                not math.isfinite(lat)
                or not math.isfinite(lon)
                or not (MIN_LATITUDE <= lat <= MAX_LATITUDE)
                or not (MIN_LONGITUDE <= lon <= MAX_LONGITUDE)
            ):
                raise HTTPException(
                    status_code=400,
                    detail="Polygon coordinates must be finite WGS84 (lat, lon) pairs.",
                )
            vertices.append((float(lat), float(lon)))

        area = PolygonStudyArea(
            id="custom_polygon",
            name="Custom AOI Polygon",
            vertices=vertices,
        )
        min_lat, min_lon, max_lat, max_lon = area.bounding_box
        span = max(max_lat - min_lat, max_lon - min_lon, 1e-4)
        min_span = max(min(max_lat - min_lat, max_lon - min_lon), 1e-4)
        # Adapt step down for small field/city AOIs while capping grid cells reasonably
        target_step = max(_MIN_POLYGON_CELL_DEG, min(min_span / 6.0, span / 10.0))
        cell_size_deg = round(min(_DEFAULT_CELL_SIZE_DEG, target_step), 4)
        poly_key = tuple((round(la, 4), round(lo, 4)) for la, lo in vertices)
        return area, ("poly", poly_key, cell_size_deg), cell_size_deg

    if not req.study_area_id:
        raise HTTPException(
            status_code=400,
            detail="Provide either 'study_area_id' or 'polygon_coordinates'.",
        )
    if req.study_area_id not in STUDY_AREA_REGISTRY:
        raise HTTPException(
            status_code=404, detail=f"StudyArea '{req.study_area_id}' not found."
        )
    return (
        STUDY_AREA_REGISTRY[req.study_area_id],
        ("area", req.study_area_id),
        _DEFAULT_CELL_SIZE_DEG,
    )


@router.get("/study-area")
def list_study_areas() -> dict[str, Any]:
    """Fetch list of all registered first-class StudyArea records."""
    areas = [area.to_dict() for area in STUDY_AREA_REGISTRY.values()]
    return {"data": areas}


@router.get("/study-area/{id}")
def get_study_area(id: str) -> dict[str, Any]:
    """Fetch metadata and bounds for a specific StudyArea."""
    if id not in STUDY_AREA_REGISTRY:
        raise HTTPException(status_code=404, detail=f"StudyArea '{id}' not found.")
    return STUDY_AREA_REGISTRY[id].to_dict()


_ZONAL_CACHE_LOCK = threading.Lock()
_ZONAL_RESULT_CACHE: OrderedDict[tuple[Any, ...], dict[str, Any]] = OrderedDict()
_MAX_ZONAL_CACHE = 256


@router.post("/study-area/zonal-statistics")
def compute_zonal_statistics(
    req: ZonalStatsRequest,
    application_service: ApplicationService = Depends(get_application_service),
) -> dict[str, Any]:
    """Compute zonal statistics summary over a StudyArea or custom polygon."""
    area, area_cache_tag, cell_size_deg = _resolve_target_area(req)

    spatial_lookup = getattr(application_service, "_spatial_lookup", None)
    repository = getattr(application_service, "_repository", None)
    cache_key = (
        id(application_service),
        id(spatial_lookup),
        id(repository),
        str(getattr(repository, "_db_path", "")),
        area_cache_tag,
        req.property_name.lower(),
        req.depth_layer.upper(),
    )

    with _ZONAL_CACHE_LOCK:
        cached = _ZONAL_RESULT_CACHE.get(cache_key)
        if cached is not None:
            _ZONAL_RESULT_CACHE.move_to_end(cache_key)
            return {"data": cached}

    zonal_service = ZonalStatisticsService(application_service)
    stats = zonal_service.compute_zonal_statistics(
        area,
        req.property_name,
        req.depth_layer,
        cell_size_deg=cell_size_deg,
    )

    with _ZONAL_CACHE_LOCK:
        _ZONAL_RESULT_CACHE[cache_key] = stats
        _ZONAL_RESULT_CACHE.move_to_end(cache_key)
        while len(_ZONAL_RESULT_CACHE) > _MAX_ZONAL_CACHE:
            _ZONAL_RESULT_CACHE.popitem(last=False)

    return {"data": stats}
