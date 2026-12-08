# ADR-0001: Project Vision

## Status
Accepted

## Context
Global scientific soil datasets—starting with the FAO/IIASA Harmonized World Soil Database (HWSD v2.0, ~30 arc-second global grid with `D1–D7` depth horizons `0–200 cm`)—are typically distributed as large raw raster archives (`.bil`/`.bilz`) paired with relational lookup tables (`hwsd.db`), making exploration inaccessible without desktop GIS tooling.

## Decision
Build **Global Soil Explorer**, an open-source Web GIS platform with clear separation between:
- Spatial lookup and compressed raster streaming (`.bilz`),
- Relational domain mapping and depth-aware scientific normalization (`WRB 2022`, `WRB 2006`, `FAO-90`, USDA texture, chemistry, hydrology, limitations),
- Vector tile visualization (`MapLibre GL JS` + `MVT`) and area/horizon-weighted regional statistics (`ZonalStatisticsService` for registered boxes and user polygons).

## Consequences
- Raw archives under `data/raw/` remain immutable; derived runtime artifacts live in `data/output/`.
- Datasets and study areas use registry abstractions (`StudyArea`, `OverlayLayer`) so future datasets or spatial stores (e.g. PostGIS) can integrate behind existing service interfaces.
