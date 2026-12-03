"""Soil observation query API endpoint routing."""

import logging
import threading
from collections import OrderedDict
from typing import Any
from weakref import WeakKeyDictionary

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status

from backend.api.dependencies import get_application_service, get_repository
from backend.api.schemas.response import (
    ChemicalPropertiesSchema,
    CoordinateSchema,
    DatasetMetadataCodes,
    DatasetMetadataSchema,
    EnvironmentalContextSchema,
    ErrorResponseSchema,
    HydraulicPropertiesSchema,
    HydrologicContextCodes,
    HydrologicContextSchema,
    LandLimitationsCodes,
    LandLimitationsSchema,
    LayerMeasurementsSchema,
    PhysicalPropertiesSchema,
    SoilClassificationCodes,
    SoilClassificationSchema,
    SoilLayerSchema,
    SoilObservationSchema,
    SoilProfileSchema,
    SoilPropertySchema,
    SoilTextureCodes,
    SoilTextureSchema,
)
from backend.application.exceptions import ApplicationServiceError
from backend.application.service import ApplicationService
from backend.domain import Coordinate
from backend.domain.exceptions import InvalidCoordinateError
from backend.repository.sqlite_repository import SQLiteSoilObservationRepository

logger = logging.getLogger(__name__)

router = APIRouter()

_SOIL_JSON_CACHE_SIZE = 4096
_SOIL_JSON_CACHE_LOCK = threading.Lock()
_SOIL_JSON_SUFFIX_CACHE: WeakKeyDictionary[Any, OrderedDict[Any, str]] = (
    WeakKeyDictionary()
)
_UNRESOLVED_ADD_PROP_1 = (
    "Additional property modifier (code 1 \u2014 unresolved HWSD2 lookup)"
)


def _lookup_desc(lookup: dict[str, str], raw_code: Any) -> str | None:
    """Resolve an optional code against a repository lookup table."""
    if raw_code is None:
        return None
    val = lookup.get(str(raw_code).upper())
    if val in (None, "", "-", "None"):
        return None
    return val


def _format_koppen(
    koppen_climate: str | None, repository: SQLiteSoilObservationRepository
) -> str | None:
    """Format Koppen climate code with description when available."""
    if not koppen_climate:
        return None
    desc = _lookup_desc(repository._koppen_lookup, koppen_climate)
    return f"{koppen_climate} \u2014 {desc}" if desc else koppen_climate


def _build_soil_schema(
    observation: Any, repository: SQLiteSoilObservationRepository
) -> SoilObservationSchema:
    """Build SoilObservationSchema from validated domain observation."""
    obs_env = observation.environmental_context
    obs_meta = observation.metadata

    return SoilObservationSchema(
        coordinate=CoordinateSchema(
            latitude=observation.coordinate.latitude,
            longitude=observation.coordinate.longitude,
        ),
        environmental_context=(
            EnvironmentalContextSchema(
                koppen_climate=_format_koppen(obs_env.koppen_climate, repository)
            )
            if obs_env
            else None
        ),
        metadata=(
            DatasetMetadataSchema(
                coverage_description=_lookup_desc(
                    repository._coverage_lookup, obs_meta.coverage
                ),
                library=obs_meta.library,
                source=obs_meta.source,
                dataset_version=obs_meta.dataset_version,
                reference_identifiers=(
                    [
                        ["SMU_ID", p[1]] if p[0] == "HWSD2_SMU_ID" else [p[0], p[1]]
                        for p in obs_meta.reference_identifiers
                    ]
                    if obs_meta.reference_identifiers
                    else None
                ),
                codes=DatasetMetadataCodes(coverage=obs_meta.coverage),
            )
            if obs_meta
            else None
        ),
        profiles=[
            SoilProfileSchema(
                composition_share=profile.composition_share,
                sequence_index=profile.sequence_index,
                classification=SoilClassificationSchema(
                    taxonomy_standard=profile.classification.taxonomy_standard,
                    class_name=profile.classification.class_name,
                    wrb4_name=profile.classification.wrb4_name,
                    wrb2_name=profile.classification.wrb2_name,
                    fao90_name=profile.classification.fao90_name,
                    wrb_phase_name=profile.classification.wrb_phase_name,
                    national_classification=(
                        profile.classification.national_classification
                    ),
                    codes=SoilClassificationCodes(
                        class_symbol=profile.classification.class_symbol,
                        wrb4_code=profile.classification.wrb4_code,
                        wrb2_code=profile.classification.wrb2_code,
                        fao90_code=profile.classification.fao90_code,
                        wrb_phase_code=profile.classification.wrb_phase_code,
                        dominant_group_code=profile.classification.dominant_group_code,
                    ),
                ),
                hydrologic_context=(
                    HydrologicContextSchema(
                        drainage_description=_lookup_desc(
                            repository._drainage_lookup,
                            profile.hydrologic_context.drainage,
                        ),
                        water_regime_description=_lookup_desc(
                            repository._swr_lookup,
                            profile.hydrologic_context.water_regime,
                        ),
                        impermeable_layer_description=_lookup_desc(
                            repository._il_lookup,
                            profile.hydrologic_context.impermeable_layer,
                        ),
                        codes=HydrologicContextCodes(
                            drainage=profile.hydrologic_context.drainage,
                            water_regime=profile.hydrologic_context.water_regime,
                            impermeable_layer=(
                                profile.hydrologic_context.impermeable_layer
                            ),
                        ),
                    )
                    if profile.hydrologic_context
                    else None
                ),
                land_limitations=(
                    LandLimitationsSchema(
                        root_depth_description=_lookup_desc(
                            repository._root_depth_lookup,
                            profile.land_limitations.root_depth,
                        ),
                        root_obstacles_description=_lookup_desc(
                            repository._roots_lookup,
                            profile.land_limitations.root_obstacles,
                        ),
                        phase1_description=_lookup_desc(
                            repository._phase_lookup,
                            profile.land_limitations.phase1,
                        ),
                        phase2_description=_lookup_desc(
                            repository._phase_lookup,
                            profile.land_limitations.phase2,
                        ),
                        additional_property_description=(
                            _lookup_desc(
                                repository._add_prop_lookup,
                                profile.land_limitations.additional_property,
                            )
                            or (
                                _UNRESOLVED_ADD_PROP_1
                                if profile.land_limitations.additional_property == 1
                                else None
                            )
                        ),
                        codes=LandLimitationsCodes(
                            root_depth=profile.land_limitations.root_depth,
                            root_obstacles=profile.land_limitations.root_obstacles,
                            phase1=profile.land_limitations.phase1,
                            phase2=profile.land_limitations.phase2,
                            additional_property=(
                                profile.land_limitations.additional_property
                            ),
                        ),
                    )
                    if profile.land_limitations
                    else None
                ),
                layers=[
                    SoilLayerSchema(
                        top_depth_cm=layer.top_depth_cm,
                        bottom_depth_cm=layer.bottom_depth_cm,
                        properties=[
                            SoilPropertySchema(
                                property_type=prop.property_type,
                                value=prop.value,
                                unit=prop.unit,
                            )
                            for prop in layer.properties
                        ],
                        texture=(
                            SoilTextureSchema(
                                usda_texture_description=_lookup_desc(
                                    repository._usda_texture_lookup,
                                    layer.texture.usda_texture,
                                ),
                                soter_texture_description=_lookup_desc(
                                    repository._soter_texture_lookup,
                                    layer.texture.soter_texture,
                                ),
                                codes=SoilTextureCodes(
                                    usda_texture=layer.texture.usda_texture,
                                    soter_texture=layer.texture.soter_texture,
                                ),
                            )
                            if layer.texture
                            else None
                        ),
                        measurements=(
                            LayerMeasurementsSchema(
                                physical=PhysicalPropertiesSchema(
                                    sand=layer.measurements.physical.sand,
                                    silt=layer.measurements.physical.silt,
                                    clay=layer.measurements.physical.clay,
                                    coarse_fragments=(
                                        layer.measurements.physical.coarse_fragments
                                    ),
                                    bulk_density=(
                                        layer.measurements.physical.bulk_density
                                    ),
                                    ref_bulk_density=(
                                        layer.measurements.physical.ref_bulk_density
                                    ),
                                ),
                                chemical=ChemicalPropertiesSchema(
                                    ph=layer.measurements.chemical.ph,
                                    organic_carbon=(
                                        layer.measurements.chemical.organic_carbon
                                    ),
                                    total_nitrogen=(
                                        layer.measurements.chemical.total_nitrogen
                                    ),
                                    cn_ratio=layer.measurements.chemical.cn_ratio,
                                    cec_soil=layer.measurements.chemical.cec_soil,
                                    cec_clay=layer.measurements.chemical.cec_clay,
                                    effective_cec=(
                                        layer.measurements.chemical.effective_cec
                                    ),
                                    teb=layer.measurements.chemical.teb,
                                    base_saturation=(
                                        layer.measurements.chemical.base_saturation
                                    ),
                                    aluminum_saturation=(
                                        layer.measurements.chemical.aluminum_saturation
                                    ),
                                    esp=layer.measurements.chemical.esp,
                                    calcium_carbonate=(
                                        layer.measurements.chemical.calcium_carbonate
                                    ),
                                    gypsum=layer.measurements.chemical.gypsum,
                                    electrical_conductivity=(
                                        layer.measurements.chemical.electrical_conductivity
                                    ),
                                ),
                                hydraulic=HydraulicPropertiesSchema(
                                    available_water_capacity=(
                                        layer.measurements.hydraulic.available_water_capacity
                                    ),
                                ),
                            )
                            if layer.measurements
                            else None
                        ),
                    )
                    for layer in profile.layers
                ],
            )
            for profile in observation.profiles
        ],
    )


def _serialize_observation_json(
    observation: Any, repository: SQLiteSoilObservationRepository
) -> str:
    """Serialize SoilObservation to JSON, caching immutable SMU payload suffixes."""
    try:
        cache_key = (
            observation.profiles,
            observation.environmental_context,
            observation.metadata,
        )
        hash(cache_key)
    except TypeError:
        return _build_soil_schema(observation, repository).model_dump_json()

    with _SOIL_JSON_CACHE_LOCK:
        repo_cache = _SOIL_JSON_SUFFIX_CACHE.get(repository)
        suffix = repo_cache.get(cache_key) if repo_cache is not None else None
        if suffix is not None and repo_cache is not None:
            repo_cache.move_to_end(cache_key)

    if suffix is None:
        full_json = _build_soil_schema(observation, repository).model_dump_json()
        split_idx = full_json.find(',"profiles":')
        if split_idx == -1:
            return full_json
        suffix = full_json[split_idx:]
        with _SOIL_JSON_CACHE_LOCK:
            repo_cache = _SOIL_JSON_SUFFIX_CACHE.get(repository)
            if repo_cache is None:
                repo_cache = OrderedDict()
                _SOIL_JSON_SUFFIX_CACHE[repository] = repo_cache
            repo_cache[cache_key] = suffix
            repo_cache.move_to_end(cache_key)
            while len(repo_cache) > _SOIL_JSON_CACHE_SIZE:
                repo_cache.popitem(last=False)

    coord_json = CoordinateSchema(
        latitude=observation.coordinate.latitude,
        longitude=observation.coordinate.longitude,
    ).model_dump_json()
    return f'{{"coordinate":{coord_json}{suffix}'


@router.get(
    "/soil",
    response_model=SoilObservationSchema,
    responses={
        200: {
            "model": SoilObservationSchema,
            "description": "Coordinates resolved and observation returned.",
        },
        204: {
            "description": (
                "Coordinates resolved to a void/ocean area (no observation)."
            )
        },
        400: {
            "model": ErrorResponseSchema,
            "description": "Geographic coordinates are invalid or out of bounds.",
        },
        503: {
            "model": ErrorResponseSchema,
            "description": "Underlying spatial index or database unavailable.",
        },
        500: {
            "model": ErrorResponseSchema,
            "description": "Unexpected application failure.",
        },
    },
    summary="Query Soil Observation",
    description=(
        "Retrieves vertical soil profile properties, texture shares, and taxonomic "
        "classifications at the specified latitude and longitude coordinates."
    ),
)
def get_soil(
    latitude: float = Query(
        ...,
        description="Geographic latitude coordinate in decimal degrees (-90 to 90).",
        json_schema_extra={"example": 52.0},
    ),
    longitude: float = Query(
        ...,
        description="Geographic longitude coordinate in decimal degrees (-180 to 180).",
        json_schema_extra={"example": 10.0},
    ),
    app_service: ApplicationService = Depends(get_application_service),
    repository: SQLiteSoilObservationRepository = Depends(get_repository),
) -> SoilObservationSchema | Response:
    """Coordinate query endpoint returning matching SoilObservation schemas."""
    # 1. Instantiate Coordinate - this triggers domain invariant validation
    try:
        coord = Coordinate(latitude=latitude, longitude=longitude)
    except InvalidCoordinateError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e),
        )
    except (ValueError, TypeError):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid coordinate parameter format.",
        )

    # 2. Invoke application service to query the coordinates pipeline
    try:
        observation = app_service.get_soil_observation(coord)
    except InvalidCoordinateError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e),
        )
    except ApplicationServiceError as e:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(e),
        )
    except Exception:
        logger.exception("An unexpected error occurred during soil query processing.")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="An unexpected internal server error occurred.",
        )

    # 3. Handle coordinate lookup returning None (void/ocean pixel)
    cache_headers = {"Cache-Control": "public, max-age=3600, s-maxage=3600"}
    if observation is None:
        return Response(status_code=status.HTTP_204_NO_CONTENT, headers=cache_headers)

    # 4. Serialize domains into explicit public Pydantic JSON schema
    return Response(
        content=_serialize_observation_json(observation, repository),
        media_type="application/json",
        headers=cache_headers,
    )
