"""FastAPI router for StudyArea management and zonal statistics execution."""

import threading
from collections import OrderedDict
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from backend.api.dependencies import get_application_service
from backend.application.service import ApplicationService
from backend.application.zonal_statistics import ZonalStatisticsService
from backend.domain.value_objects.study_area import (
    AdministrativeStudyArea,
    BoundingBoxStudyArea,
    StudyArea,
)

router = APIRouter()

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
    """Request payload for computing zonal statistics over a StudyArea."""

    study_area_id: str = Field(
        ..., description="Target StudyArea ID (e.g. 'world', 'india', 'europe')"
    )
    property_name: str = Field(
        "ph",
        description="Target soil property attribute (e.g. 'ph', 'organic_carbon')",
    )
    depth_layer: str = Field(
        "D1", description="Horizon depth layer identifier ('D1' through 'D7')"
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
    """Compute zonal statistics summary over a StudyArea."""
    if req.study_area_id not in STUDY_AREA_REGISTRY:
        raise HTTPException(
            status_code=404, detail=f"StudyArea '{req.study_area_id}' not found."
        )

    area = STUDY_AREA_REGISTRY[req.study_area_id]
    spatial_lookup = getattr(application_service, "_spatial_lookup", None)
    repository = getattr(application_service, "_repository", None)
    cache_key = (
        id(application_service),
        id(spatial_lookup),
        id(repository),
        str(getattr(repository, "_db_path", "")),
        req.study_area_id,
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
        area, req.property_name, req.depth_layer
    )

    with _ZONAL_CACHE_LOCK:
        _ZONAL_RESULT_CACHE[cache_key] = stats
        _ZONAL_RESULT_CACHE.move_to_end(cache_key)
        while len(_ZONAL_RESULT_CACHE) > _MAX_ZONAL_CACHE:
            _ZONAL_RESULT_CACHE.popitem(last=False)

    return {"data": stats}
