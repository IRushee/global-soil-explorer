"""Zonal Statistics Service for spatial aggregates over StudyArea geometries."""

import math
import struct
from collections import defaultdict
from typing import Any

from backend.application.service import ApplicationService
from backend.domain.value_objects.coordinate import (
    MAX_LATITUDE,
    MAX_LONGITUDE,
    MIN_LATITUDE,
    MIN_LONGITUDE,
    Coordinate,
)
from backend.domain.value_objects.study_area import StudyArea

_UINT16_STRUCT = struct.Struct("<H")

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
    "total_n": "total_nitrogen",
    "ec": "electrical_conductivity",
    "elec_cond": "electrical_conductivity",
    "caco3": "calcium_carbonate",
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

    @staticmethod
    def _is_valid_grid_coord(lat: float, lon: float) -> bool:
        """Return True when lat/lon are finite and inside WGS84 bounds."""
        return (
            math.isfinite(lat)
            and math.isfinite(lon)
            and MIN_LATITUDE <= lat <= MAX_LATITUDE
            and MIN_LONGITUDE <= lon <= MAX_LONGITUDE
        )

    def _accumulate_grid_weights(
        self,
        study_area: StudyArea,
        spatial_lookup: Any,
        cell_size_deg: float,
    ) -> dict[int, tuple[float, int]] | None:
        """Batch-resolve grid into `{smu_id: (total_area_weight, cell_count)}`."""
        bilz = getattr(spatial_lookup, "_bilz_reader", None)
        if bilz is None:
            return None

        min_lon, max_lat = bilz.min_lon, bilz.max_lat
        xdim, ydim = bilz.xdim, bilz.ydim
        nrows, ncols, nodata = bilz.nrows, bilz.ncols, bilz.nodata

        lat_weights: dict[float, float] = {}
        row_pixels: dict[int, list[tuple[int, float]]] = defaultdict(list)

        for lat, lon in study_area.get_grid_mask(cell_size_deg=cell_size_deg):
            if not self._is_valid_grid_coord(lat, lon):
                continue
            col = ncols - 1 if lon == MAX_LONGITUDE else int((lon - min_lon) / xdim)
            row = nrows - 1 if lat == MIN_LATITUDE else int((max_lat - lat) / ydim)
            if not (0 <= col < ncols and 0 <= row < nrows):
                continue
            w = lat_weights.get(lat)
            if w is None:
                w = max(1e-6, math.cos(math.radians(lat)))
                lat_weights[lat] = w
            row_pixels[row].append((col, w))

        if not row_pixels:
            return {}

        row_buffers = bilz.get_rows(sorted(row_pixels))
        smu_weights: dict[int, tuple[float, int]] = {}
        unpack_from = _UINT16_STRUCT.unpack_from

        for row, entries in row_pixels.items():
            row_bytes = row_buffers.get(row)
            if not row_bytes:
                continue
            buf_len = len(row_bytes)
            for col, w in entries:
                offset = col * 2
                if offset + 2 > buf_len:
                    continue
                smu_id = int(unpack_from(row_bytes, offset)[0])
                if smu_id in (0, nodata):
                    continue
                prev = smu_weights.get(smu_id)
                smu_weights[smu_id] = (w, 1) if prev is None else (
                    prev[0] + w,
                    prev[1] + 1,
                )

        return smu_weights

    def _resolve_weights_fallback(
        self,
        study_area: StudyArea,
        spatial_lookup: Any,
        cell_size_deg: float,
    ) -> dict[int, tuple[float, int]]:
        """Resolve grid weights via standard SpatialLookupService.resolve."""
        smu_weights: dict[int, tuple[float, int]] = {}
        lat_weights: dict[float, float] = {}
        for lat, lon in study_area.get_grid_mask(cell_size_deg=cell_size_deg):
            try:
                coord = Coordinate(lat, lon)
                smu_id = spatial_lookup.resolve(coord)
            except Exception:
                continue
            if smu_id is None:
                continue
            w = lat_weights.get(lat)
            if w is None:
                w = max(1e-6, math.cos(math.radians(lat)))
                lat_weights[lat] = w
            prev = smu_weights.get(smu_id)
            smu_weights[smu_id] = (w, 1) if prev is None else (prev[0] + w, prev[1] + 1)
        return smu_weights

    def _compute_zonal_batched(  # noqa: PLR0913
        self,
        study_area: StudyArea,
        spatial_lookup: Any,
        repository: Any,
        property_name: str,
        depth_layer: str,
        target_bounds: tuple[float, float] | None,
        prop_raw: str,
        prop_clean: str,
        cell_size_deg: float,
    ) -> dict[str, Any]:
        """Compute zonal stats using batched raster reads and SQL summaries."""
        smu_weights = self._accumulate_grid_weights(
            study_area, spatial_lookup, cell_size_deg
        )
        if smu_weights is None:
            smu_weights = self._resolve_weights_fallback(
                study_area, spatial_lookup, cell_size_deg
            )

        if not smu_weights:
            return self._format_zonal_result(
                study_area.id, property_name, depth_layer, [], {}
            )

        summarize_fn = getattr(repository, "summarize_zonal_property", None)
        smu_summaries = (
            summarize_fn(set(smu_weights), prop_clean, target_bounds)
            if callable(summarize_fn)
            else None
        )
        if smu_summaries is None:
            smu_summaries = {}
            for smu_id in smu_weights:
                try:
                    obs = repository.get_by_key(smu_id)
                except KeyError:
                    obs = None
                if obs and obs.profiles:
                    smu_summaries[smu_id] = self._summarize_observation(
                        obs, target_bounds, prop_raw, prop_clean
                    )
                else:
                    smu_summaries[smu_id] = ([], [])

        soil_class_counts: dict[str, float] = {}
        weighted_values: list[tuple[float, float]] = []
        total_obs_count = 0
        for smu_id, (area_weight, cell_count) in smu_weights.items():
            summary = smu_summaries.get(smu_id)
            if not summary:
                continue
            class_shares, smu_vals = summary
            for class_name, share in class_shares:
                soil_class_counts[class_name] = (
                    soil_class_counts.get(class_name, 0.0) + share * area_weight
                )
            if smu_vals:
                total_obs_count += cell_count * len(smu_vals)
                for val, share in smu_vals:
                    weighted_values.append((val, share * area_weight))

        return self._format_zonal_result(
            study_area.id,
            property_name,
            depth_layer,
            weighted_values,
            soil_class_counts,
            total_count=total_obs_count,
        )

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
        target_bounds = HORIZON_DEPTH_BOUNDS.get(depth_layer.upper())
        prop_raw = property_name.lower()
        prop_clean = PROPERTY_ALIASES.get(prop_raw, prop_raw)

        spatial_lookup = getattr(self.application_service, "_spatial_lookup", None)
        repository = getattr(self.application_service, "_repository", None)
        if spatial_lookup is not None and repository is not None:
            return self._compute_zonal_batched(
                study_area,
                spatial_lookup,
                repository,
                property_name,
                depth_layer,
                target_bounds,
                prop_raw,
                prop_clean,
                cell_size_deg,
            )

        weighted_values: list[tuple[float, float]] = []
        soil_class_counts: dict[str, float] = {}
        smu_cache: dict[int, Any] = {}

        # Fallback path when lookup/repository attributes are absent
        for lat, lon in study_area.get_grid_mask(cell_size_deg=cell_size_deg):
            try:
                coord = Coordinate(lat, lon)
                summary = self._resolve_point_summary(
                    coord,
                    spatial_lookup,
                    repository,
                    smu_cache,
                    None,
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
    def _format_zonal_result(  # noqa: PLR0913
        study_area_id: str,
        property_name: str,
        depth_layer: str,
        weighted_values: list[tuple[float, float]],
        soil_class_counts: dict[str, float],
        total_count: int | None = None,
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

        obs_count = total_count if total_count is not None else len(weighted_values)
        raw_vals = [v for v, _ in weighted_values]
        min_val = min(raw_vals)
        max_val = max(raw_vals)
        total_weight = sum(w for _, w in weighted_values)
        if total_weight > 0.0:
            mean_val = sum(w * v for v, w in weighted_values) / total_weight
            variance = (
                sum(w * (v - mean_val) ** 2 for v, w in weighted_values) / total_weight
                if obs_count > 1
                else 0.0
            )
        else:
            mean_val = sum(raw_vals) / len(weighted_values)
            variance = (
                sum((v - mean_val) ** 2 for v in raw_vals) / len(weighted_values)
                if obs_count > 1
                else 0.0
            )
        std_dev = math.sqrt(variance)

        return {
            "study_area_id": study_area_id,
            "property_name": property_name,
            "depth_layer": depth_layer,
            "count": obs_count,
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
