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

_CORE_MEASUREMENT_KEYS: tuple[tuple[str, str], ...] = (
    ("ph_water", "ph"),
    ("organic_carbon", "organic_carbon"),
    ("sand", "sand"),
    ("clay", "clay"),
    ("bulk_density", "bulk_density"),
)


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
        weighted_values: list[tuple[float, float]] = []
        soil_class_counts: dict[str, float] = {}
        target_bounds = HORIZON_DEPTH_BOUNDS.get(depth_layer.upper())
        prop_raw = property_name.lower()
        prop_clean = PROPERTY_ALIASES.get(prop_raw, prop_raw)

        spatial_lookup = getattr(self.application_service, "_spatial_lookup", None)
        repository = getattr(self.application_service, "_repository", None)
        smu_cache: dict[int, Any] = {}
        smu_summary_cache: dict[
            int, tuple[list[tuple[str, float]], list[tuple[float, float]]]
        ] = {}
        use_fast_smu_cache = spatial_lookup is not None and repository is not None

        # Sample grid mask within StudyArea
        for lat, lon in study_area.get_grid_mask(cell_size_deg=cell_size_deg):
            try:
                coord = Coordinate(lat, lon)
                summary = self._resolve_point_summary(
                    coord,
                    spatial_lookup,
                    repository,
                    smu_cache,
                    smu_summary_cache if use_fast_smu_cache else None,
                    target_bounds,
                    prop_raw,
                    prop_clean,
                )
                if summary is None:
                    continue
                class_shares, smu_vals = summary
                area_weight = max(1e-6, math.cos(math.radians(coord.latitude)))
                for class_name, share in class_shares:
                    soil_class_counts[class_name] = (
                        soil_class_counts.get(class_name, 0.0) + share * area_weight
                    )
                if smu_vals:
                    weighted_values.extend(
                        (val, share * area_weight) for val, share in smu_vals
                    )
            except Exception:
                continue

        return self._format_zonal_result(
            study_area.id,
            property_name,
            depth_layer,
            weighted_values,
            soil_class_counts,
        )

    def _resolve_point_summary(  # noqa: PLR0913
        self,
        coord: Coordinate,
        spatial_lookup: Any,
        repository: Any,
        smu_cache: dict[int, Any],
        smu_summary_cache: dict[
            int, tuple[list[tuple[str, float]], list[tuple[float, float]]]
        ]
        | None,
        target_bounds: tuple[float, float] | None,
        prop_raw: str,
        prop_clean: str,
    ) -> tuple[list[tuple[str, float]], list[tuple[float, float]]] | None:
        """Resolve a grid point to its cached (class_shares, weighted_vals) summary."""
        if smu_summary_cache is not None:
            smu_id = spatial_lookup.resolve(coord)
            if smu_id is None:
                return None
            summary = smu_summary_cache.get(smu_id)
            if summary is None:
                obs = smu_cache.get(smu_id)
                if obs is None and smu_id not in smu_cache:
                    try:
                        obs = repository.get_by_key(smu_id)
                    except KeyError:
                        obs = None
                    smu_cache[smu_id] = obs
                summary = (
                    self._summarize_observation(
                        obs, target_bounds, prop_raw, prop_clean
                    )
                    if obs and obs.profiles
                    else ([], [])
                )
                smu_summary_cache[smu_id] = summary
            return summary

        obs = self._resolve_observation(coord, spatial_lookup, repository, smu_cache)
        if not obs or not obs.profiles:
            return None
        return self._summarize_observation(obs, target_bounds, prop_raw, prop_clean)

    @staticmethod
    def _format_zonal_result(
        study_area_id: str,
        property_name: str,
        depth_layer: str,
        weighted_values: list[tuple[float, float]],
        soil_class_counts: dict[str, float],
    ) -> dict[str, Any]:
        """Compute weighted summary statistics dictionary from zone values."""
        dominant_class = (
            max(soil_class_counts, key=lambda k: soil_class_counts[k])
            if soil_class_counts
            else None
        )
        if not weighted_values:
            return {
                "study_area_id": study_area_id,
                "property_name": property_name,
                "depth_layer": depth_layer,
                "count": 0,
                "mean": None,
                "min": None,
                "max": None,
                "std_dev": None,
                "dominant_soil_class": dominant_class,
            }

        n = len(weighted_values)
        raw_vals = [v for v, _ in weighted_values]
        min_val = min(raw_vals)
        max_val = max(raw_vals)
        total_weight = sum(w for _, w in weighted_values)
        if total_weight > 0.0:
            mean_val = sum(w * v for v, w in weighted_values) / total_weight
            variance = (
                sum(w * (v - mean_val) ** 2 for v, w in weighted_values) / total_weight
                if n > 1
                else 0.0
            )
        else:
            mean_val = sum(raw_vals) / n
            variance = (
                sum((v - mean_val) ** 2 for v in raw_vals) / n if n > 1 else 0.0
            )
        std_dev = math.sqrt(variance)

        return {
            "study_area_id": study_area_id,
            "property_name": property_name,
            "depth_layer": depth_layer,
            "count": n,
            "mean": round(mean_val, 4),
            "min": round(min_val, 4),
            "max": round(max_val, 4),
            "std_dev": round(std_dev, 4),
            "dominant_soil_class": dominant_class,
        }

    def _has_core_measurements(self, layer: Any) -> bool:
        """Return True if layer contains at least one core soil measurement."""
        return any(
            self._extract_property_value_normalized(layer, raw, clean) is not None
            for raw, clean in _CORE_MEASUREMENT_KEYS
        )

    def _extract_valid_layer_value(
        self, layer: Any, prop_raw: str, prop_clean: str
    ) -> float | None:
        """Extract finite property value, skipping non-soil AWC=0 rows."""
        val = self._extract_property_value_normalized(layer, prop_raw, prop_clean)
        if val is None or not math.isfinite(val):
            return None
        if (
            prop_clean == "available_water_capacity"
            and val == 0.0
            and not self._has_core_measurements(layer)
        ):
            return None
        return val

    def _summarize_observation(
        self,
        obs: Any,
        target_bounds: tuple[float, float] | None,
        prop_raw: str,
        prop_clean: str,
    ) -> tuple[list[tuple[str, float]], list[tuple[float, float]]]:
        """Extract class shares and weighted (value, share) pairs for an SMU."""
        class_shares: list[tuple[str, float]] = []
        weighted_vals: list[tuple[float, float]] = []
        for profile in obs.profiles:
            share = (
                float(profile.composition_share)
                if profile.composition_share is not None
                else 100.0
            )
            class_shares.append((profile.classification.class_name, share))

            profile_vals: list[tuple[float, float]] = []
            for layer in profile.layers:
                if target_bounds is not None and (
                    layer.top_depth_cm != target_bounds[0]
                    or layer.bottom_depth_cm != target_bounds[1]
                ):
                    continue
                val = self._extract_valid_layer_value(layer, prop_raw, prop_clean)
                if val is not None:
                    profile_vals.append((val, share))

            if (
                prop_clean == "available_water_capacity"
                and not profile_vals
                and target_bounds is not None
                and target_bounds != (0.0, 20.0)
            ):
                for layer in profile.layers:
                    if layer.top_depth_cm != 0.0:
                        continue
                    val = self._extract_valid_layer_value(layer, prop_raw, prop_clean)
                    if val is not None:
                        profile_vals.append((val, share))

            weighted_vals.extend(profile_vals)
        return class_shares, weighted_vals

    def _extract_property_value(self, layer: Any, property_name: str) -> float | None:
        """Extract numeric soil property value from a SoilLayer."""
        prop_raw = property_name.lower()
        prop_clean = PROPERTY_ALIASES.get(prop_raw, prop_raw)
        return self._extract_property_value_normalized(layer, prop_raw, prop_clean)

    def _extract_property_value_normalized(
        self, layer: Any, prop_raw: str, prop_clean: str
    ) -> float | None:
        """Extract numeric soil property using pre-normalized property keys."""
        meas = getattr(layer, "measurements", None)
        if meas is not None:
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

        props = getattr(layer, "properties", None)
        if props:
            for p in props:
                ptype = getattr(p, "property_type", "")
                ptype_str = getattr(ptype, "value", str(ptype)).lower()
                if ptype_str in (prop_raw, prop_clean):
                    return float(p.value)
        return None
