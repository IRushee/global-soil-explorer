"""First-class StudyArea domain model abstraction hierarchy.

Supports arbitrary geographical Areas of Interest (AOIs) including Bounding Boxes,
Polygons (Ray-Casting Point-in-Polygon), and Administrative Boundaries.
"""

from abc import ABC, abstractmethod
from collections.abc import Generator, Sequence
from typing import Any

from backend.domain.value_objects.coordinate import Coordinate

MIN_POLYGON_VERTICES = 3


class StudyArea(ABC):
    """Abstract base class representing a geographic Area of Interest (AOI)."""

    def __init__(self, id: str, name: str, projection: str = "EPSG:4326") -> None:
        self.id = id
        self.name = name
        self.projection = projection

    @property
    @abstractmethod
    def bounding_box(self) -> tuple[float, float, float, float]:
        """Return bounding box as (min_lat, min_lon, max_lat, max_lon)."""

    @abstractmethod
    def contains(self, coordinate: Coordinate) -> bool:
        """Verify if a coordinate lies within the boundaries of this StudyArea."""

    @abstractmethod
    def get_grid_mask(
        self, cell_size_deg: float = 0.05
    ) -> Generator[tuple[float, float], None, None]:
        """Generate grid cell center coordinates (lat, lon) in this study area."""

    def to_dict(self) -> dict[str, Any]:
        """Serialize study area metadata and bounding box to a dictionary."""
        min_lat, min_lon, max_lat, max_lon = self.bounding_box
        return {
            "id": self.id,
            "name": self.name,
            "projection": self.projection,
            "bounding_box": {
                "min_lat": min_lat,
                "min_lon": min_lon,
                "max_lat": max_lat,
                "max_lon": max_lon,
            },
            "bounds": [[min_lon, min_lat], [max_lon, max_lat]],
        }


class BoundingBoxStudyArea(StudyArea):
    """Concrete StudyArea defined by minimum and maximum latitude/longitude pairs."""

    def __init__(  # noqa: PLR0913
        self,
        id: str,
        name: str,
        min_lat: float,
        min_lon: float,
        max_lat: float,
        max_lon: float,
        projection: str = "EPSG:4326",
    ) -> None:
        super().__init__(id, name, projection)
        self.min_lat = min_lat
        self.min_lon = min_lon
        self.max_lat = max_lat
        self.max_lon = max_lon

    @property
    def bounding_box(self) -> tuple[float, float, float, float]:
        """Return (min_lat, min_lon, max_lat, max_lon)."""
        return (self.min_lat, self.min_lon, self.max_lat, self.max_lon)

    def contains(self, coordinate: Coordinate) -> bool:
        """Return True if coordinate is inside the bounding box."""
        return (
            self.min_lat <= coordinate.latitude <= self.max_lat
            and self.min_lon <= coordinate.longitude <= self.max_lon
        )

    def get_grid_mask(
        self, cell_size_deg: float = 0.05
    ) -> Generator[tuple[float, float], None, None]:
        """Yield cell center coordinates across the bounding box."""
        lat = self.min_lat + cell_size_deg / 2.0
        while lat <= self.max_lat:
            lon = self.min_lon + cell_size_deg / 2.0
            while lon <= self.max_lon:
                yield (round(lat, 6), round(lon, 6))
                lon += cell_size_deg
            lat += cell_size_deg


class PolygonStudyArea(StudyArea):
    """Concrete StudyArea defined by a polygon ring (Ray-Casting containment)."""

    def __init__(  # noqa: PLR0913
        self,
        id: str,
        name: str,
        vertices: Sequence[tuple[float, float]],
        projection: str = "EPSG:4326",
    ) -> None:
        super().__init__(id, name, projection)
        if len(vertices) < MIN_POLYGON_VERTICES:
            raise ValueError("PolygonStudyArea requires at least 3 vertices.")
        self.vertices = list(vertices)

        lats = [v[0] for v in self.vertices]
        lons = [v[1] for v in self.vertices]
        self._min_lat = min(lats)
        self._max_lat = max(lats)
        self._min_lon = min(lons)
        self._max_lon = max(lons)

    @property
    def bounding_box(self) -> tuple[float, float, float, float]:
        """Return bounding box enclosing the polygon vertices."""
        return (self._min_lat, self._min_lon, self._max_lat, self._max_lon)

    def contains(self, coordinate: Coordinate) -> bool:
        """Check point-in-polygon containment using ray casting."""
        return self._contains_point(coordinate.latitude, coordinate.longitude)

    def _contains_point(self, lat: float, lon: float) -> bool:
        """Check point-in-polygon containment for raw (lat, lon) coordinates."""
        if not (
            self._min_lat <= lat <= self._max_lat
            and self._min_lon <= lon <= self._max_lon
        ):
            return False

        inside = False
        n = len(self.vertices)
        for i in range(n):
            j = (i - 1) % n
            lat_i, lon_i = self.vertices[i]
            lat_j, lon_j = self.vertices[j]

            intersect = ((lon_i > lon) != (lon_j > lon)) and (
                lat
                < (lat_j - lat_i) * (lon - lon_i) / (lon_j - lon_i + 1e-12) + lat_i
            )
            if intersect:
                inside = not inside
        return inside

    def get_grid_mask(
        self, cell_size_deg: float = 0.05
    ) -> Generator[tuple[float, float], None, None]:
        """Yield grid cell center coordinates lying inside the polygon."""
        lat = self._min_lat + cell_size_deg / 2.0
        while lat <= self._max_lat:
            lon = self._min_lon + cell_size_deg / 2.0
            while lon <= self._max_lon:
                if self._contains_point(lat, lon):
                    yield (round(lat, 6), round(lon, 6))
                lon += cell_size_deg
            lat += cell_size_deg


class AdministrativeStudyArea(BoundingBoxStudyArea):
    """Concrete StudyArea representing ISO country / administrative regions."""

    def __init__(  # noqa: PLR0913
        self,
        id: str,
        name: str,
        iso_code: str,
        min_lat: float,
        min_lon: float,
        max_lat: float,
        max_lon: float,
        projection: str = "EPSG:4326",
    ) -> None:
        super().__init__(id, name, min_lat, min_lon, max_lat, max_lon, projection)
        self.iso_code = iso_code

    def to_dict(self) -> dict[str, Any]:
        """Serialize study area including ISO administrative code."""
        data = super().to_dict()
        data["iso_code"] = self.iso_code
        return data
