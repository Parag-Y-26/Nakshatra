# Maharashtra Geospatial Datasets (`src/mcp/data/`)

This directory contains the bundled open-data reference layers used by `maharashtra-geo-mcp` for district resolution, mineral belts, soil profiles, rainfall normals, and offline example snapshots.

## 1. 36-District Administrative Boundaries (`mhDistrictBoundaries.json`)

- **Source:** [geoBoundaries gbOpen](https://www.geoboundaries.org/) `IND` ADM2 (`Pathways Data Pvt. Ltd.` / `lgdirectory.gov.in` Local Government Directory)
- **License:** Open Data Commons Open Database License 1.0 (ODbL 1.0)
- **Retrieved:** `2026-12-15`
- **Format:** Simplified GeoJSON `FeatureCollection` (36 Maharashtra districts, `Polygon` and `MultiPolygon` geometries with precomputed per-district bounding boxes and centroids)
- **Footprint:** `391,559` bytes raw (`~382 KB`), `109,452` bytes gzipped (`~107 KB` — well under the `600 KB` gzipped target)
- **ID Mapping:** Maps 1:1 to all 36 `MH_DISTRICTS` IDs in `mhDistricts.ts`, including renamed and newly formed districts:
  - `ahilyanagar` (formerly Ahmednagar)
  - `chhatrapati_sambhajinagar` (formerly Aurangabad)
  - `dharashiv` (formerly Osmanabad)
  - `palghar` (split from Thane in 2014)
- **Usage:** Backed by `resolveDistrict(lat, lon)` in `src/mcp/geo.ts` (bbox precheck -> point-in-polygon with MultiPolygon & hole support -> nearest-edge fallback within `0.75 km` on land borders for simplification tolerance and `15 km` west of the Konkan coastline -> `null` outside Maharashtra).

## 2. State Visual Clip Outline & Geo Atlas (`mhGeoAtlas.ts`)

- **`MAHARASHTRA_POLYGON`:** Simplified outer state boundary outline derived from geoBoundaries `IND` ADM1 / ADM2 coastline alignment, used solely for visual canvas clipping in `GoogleMapFieldOverlay.ts`. All programmatic state-membership checks delegate to `isPointInMaharashtra` in `src/mcp/geo.ts` (backed by the 36 ADM2 district polygons).
- **`MH_MINERAL_DEPOSITS`:** 31 georeferenced Maharashtra mineral deposit sites sourced from Directorate of Geology & Mining (DGM) Maharashtra, Indian Bureau of Mines (IBM) Indian Minerals Yearbook, and Geological Survey of India (GSI) Bhukosh.
- **`MH_DISTRICT_RAINFALL_MM`:** 36-district India Meteorological Department (IMD) 30-year district-average annual rainfall normals (mm/yr). Distinct from NASA POWER `0.5° × 0.5°` point reanalysis climatology returned by `fetchNasaPowerClimatology`.

## 3. District Mineral & Soil Reference Tables (`mhMinerals.ts`, `mhSoilByDistrict.ts`)

- **`MH_MINERALS_36`:** Cited district-level mineral belts and major deposits across all 36 districts (DGM Maharashtra, IBM Yearbook, GSI Bhukosh), cross-checked by unit tests against `MH_MINERAL_DEPOSITS` and `resolveDistrict`.
- **`MH_SOIL_BY_DISTRICT`:** NBSS&LUP district soil survey fallback profiles (clay/sand/silt percentages summing to 100%, typical pH) paired with live Open-Meteo surface moisture when SoilGrids v2.0 is unavailable.

## 4. Captured Example Snapshots (`exampleSnapshots.json`)

- Generated via `scripts/capture-snapshot.ts` calling `buildAreaProfile()` at real town coordinates (Waksai `18.76363, 73.45275`, Chandrapur `19.9615, 79.2961`, Ratnagiri `16.9902, 73.3120`).
- Normalized at load time in `src/mcp/presets.ts`: district/division from `resolveDistrict`, terrain slope/aspect/relief from the 5-point stencil via `computeSlopeAndAspect`, EAQI and label from pollutant concentrations via EEA 2024 `computeEaqi`, and IMD district rainfall normal referenced alongside NASA POWER point climatology.
