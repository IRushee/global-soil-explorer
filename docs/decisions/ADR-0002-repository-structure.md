# ADR-0002: Repository Structure

## Status
Accepted

## Context
The platform pairs a Python geospatial/scientific API with a TypeScript/React MapLibre client, reproducible data-preprocessing scripts, and automated verification suites.

## Decision
Organize the repository into clear top-level boundaries:
- `backend/`: FastAPI routers (`api/`), application workflows (`application/`), domain entities/value objects (`domain/`), SQLite persistence (`repository/`), raster lookup and `.bilz` codecs (`spatial/`), and preprocessing + MVT tile generation (`processing/`).
- `frontend/`: React + TypeScript + Vite SPA (`src/layouts/`, `src/components/`, `src/map/`, `src/store/`, `src/api/`, `src/utils/`).
- `tests/`: Pytest suite covering API contracts, security headers, domain invariants, `.bilz` parity, MVT geometry, and zonal statistics (`frontend/src/test/` holds Vitest UI/unit suites).
- `data/`: `raw/` (read-only source inputs) and `output/` (`hwsd.db`, `HWSD2.bilz` runtime assets).
- `docs/`: Architecture, UX, HWSD domain notes, and `decisions/` ADRs.

## Consequences
- Backend and frontend evolve and test independently while sharing explicit HTTP/MVT schemas under `/v1/`.
