"""Zonal Statistics Service for spatial aggregates over StudyArea geometries."""

import math
from typing import Any

from backend.application.service import ApplicationService
from backend.domain.value_objects.coordinate import Coordinate
from backend.domain.value_objects.study_area import StudyArea

HORIZON_DEPTH_BOUNDS: dict[str, tuple[float, float]] = {
    "D1": (0.0, 20.0),
    "D2": (20.0, 40.0),
    "D3": (40.0, 60.0),
    "D4": (60.0, 80.0),
    "D5": (80.0, 100.0),
    "D6": (100.0, 150.0),
    "D7": (150.0, 200.0),
}

PROPERTY_ALIASES: dict[str, str] = {
    "ph_water": "ph",
    "org_carbon": "organic_carbon",
    "bulk": "bulk_density",
    "coarse": "coarse_fragments",
    "awc": "available_water_capacity",
}


class ZonalStatisticsService:
    """Service executing zonal statistics calculations over StudyArea bounds."""

    def __init__(self, application_service: ApplicationService) -> None:
        self.application_service = application_service

    def _resolve_observation(
        self,
        coord: Coordinate,
        spatial_lookup: Any,
        repository: Any,
        smu_cache: dict[int, Any],
    ) -> Any:
        """Resolve an observation, caching SMU repository reads per zonal query."""
        if spatial_lookup is not None and repository is not None:
            smu_id = spatial_lookup.resolve(coord)
            if smu_id is None:
                return None
            if smu_id not in smu_cache:
                try:
                    smu_cache[smu_id] = repository.get_by_key(smu_id)
                except KeyError:
                    smu_cache[smu_id] = None
            return smu_cache[smu_id]
        return self.application_service.get_soil_observation(coord)

    def compute_zonal_statistics(
        self,
        study_area: StudyArea,
        property_name: str,
        depth_layer: str = "D1",
        cell_size_deg: float = 0.5,
    ) -> dict[str, Any]:
        """Calculate summary statistics (mean, min, max, std_dev, count) over a zone.

        Args:
            study_area: Target StudyArea instance.
            property_name: Soil property attribute to analyze (e.g. 'ph', 'sand').
            depth_layer: Depth horizon identifier ('D1' to 'D7').
            cell_size_deg: Grid sampling step in decimal degrees.

        Returns:
            Dictionary containing zonal statistics summary.
        """
        values: list[float] = []
        soil_class_counts: dict[str, float] = {}
        target_bounds = HORIZON_DEPTH_BOUNDS.get(depth_layer.upper())

        spatial_lookup = getattr(self.application_service, "_spatial_lookup", None)
        repository = getattr(self.application_service, "_repository", None)
        smu_cache: dict[int, Any] = {}

        # Sample grid mask within StudyArea
        for lat, lon in study_area.get_grid_mask(cell_size_deg=cell_size_deg):
            try:
                obs = self._resolve_observation(
                    Coordinate(lat, lon), spatial_lookup, repository, smu_cache
                )
                if not obs or not obs.profiles:
                    continue

                for profile in obs.profiles:
                    share = (
                        profile.composition_share
                        if profile.composition_share is not None
                        else 1.0
                    )
                    class_name = profile.classification.class_name
                    soil_class_counts[class_name] = (
                        soil_class_counts.get(class_name, 0.0) + share
                    )

                    for layer in profile.layers:
                        if target_bounds is not None and (
                            layer.top_depth_cm != target_bounds[0]
                            or layer.bottom_depth_cm != target_bounds[1]
                        ):
                            continue
                        val = self._extract_property_value(layer, property_name)
                        if val is not None and math.isfinite(val):
                            values.append(val)
            except Exception:
                continue

        dominant_class = (
            max(soil_class_counts, key=lambda k: soil_class_counts[k])
            if soil_class_counts
            else None
        )

        if not values:
            return {
                "study_area_id": study_area.id,
                "property_name": property_name,
                "depth_layer": depth_layer,
                "count": 0,
                "mean": None,
                "min": None,
                "max": None,
                "std_dev": None,
                "dominant_soil_class": dominant_class,
            }

        n = len(values)
        mean_val = sum(values) / n
        min_val = min(values)
        max_val = max(values)
        variance = sum((x - mean_val) ** 2 for x in values) / n if n > 1 else 0.0
        std_dev = math.sqrt(variance)

        return {
            "study_area_id": study_area.id,
            "property_name": property_name,
            "depth_layer": depth_layer,
            "count": n,
            "mean": round(mean_val, 4),
            "min": round(min_val, 4),
            "max": round(max_val, 4),
            "std_dev": round(std_dev, 4),
            "dominant_soil_class": dominant_class,
        }

    def _extract_property_value(self, layer: Any, property_name: str) -> float | None:
        """Extract numeric soil property value from a SoilLayer."""
        prop_raw = property_name.lower()
        prop_clean = PROPERTY_ALIASES.get(prop_raw, prop_raw)

        if hasattr(layer, "measurements") and layer.measurements is not None:
            meas = layer.measurements
            for category in ("physical", "chemical", "hydraulic"):
                cat_obj = getattr(meas, category, None)
                if cat_obj is None:
                    continue
                if isinstance(cat_obj, dict) and prop_clean in cat_obj:
                    val = cat_obj[prop_clean]
                    return float(val) if val is not None else None
                val = getattr(cat_obj, prop_clean, None)
                if val is not None:
                    return float(val)

        if hasattr(layer, "properties"):
            for p in layer.properties:
                ptype = getattr(p, "property_type", "")
                ptype_str = getattr(ptype, "value", str(ptype)).lower()
                if ptype_str in (prop_raw, prop_clean):
                    return float(p.value)
        return None
