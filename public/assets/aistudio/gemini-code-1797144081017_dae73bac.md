Build **Maharashtra Geo-Intelligence MCP (Prototype 1)** — a Python Model Context Protocol (MCP) server that unifies free, legal Government of India, Maharashtra, and open geospatial APIs/datasets so any AI assistant can inspect an area's detailed geographical characteristics and render interactive map markings across **10 environmental, physical, and infrastructure layers**—strictly excluding private land ownership records (no 7/12, sale deeds, or PII).

### 1. Problem & Goal
Indian government geospatial and environmental data is heavily fragmented across ministries, state portals, and incompatible formats (WMS, CSV, JSON, portals). This MCP server solves that for **Maharashtra (all 36 districts)** by accepting any village, town, taluka, district, PIN code, or `lat,lon` coordinate and returning:
1. Structured, source-cited geographical intelligence via modular MCP tools.
2. A self-contained, interactive **Leaflet.js HTML map** with toggleable ministry overlays, color-coded feature markings, and GeoJSON export.

### 2. Prototype 1 Scope — The 10 Core Layers & Free Data Sources
Design every layer to work **out of the box with zero API keys** using open government/public APIs, while automatically enriching with official Indian ministry feeds whenever optional free environment keys (`DATA_GOV_IN_API_KEY`, `IMD_API_KEY`) are provided:

1. **AQI (Air Quality):** Live CPCB station AQI via `data.gov.in` (optional free key) + **Open-Meteo Air Quality API** zero-key fallback (PM2.5, PM10, NO₂, O₃, AQI for rural/urban Maharashtra).
2. **Wind:** Live 10m & 80m wind speed, direction, and gusts (**Open-Meteo**) + 30-year wind speed climatology (**NASA POWER**) + IMD wind warnings (`api.imd.gov.in`).
3. **Rainfall & Monsoon:** 30-year monthly rainfall normals and Jun–Sep monsoon share (**NASA POWER**) + 5-day district rainfall forecast and warnings (**IMD API**).
4. **Groundwater:** Maharashtra **GSDA** 6-hourly/hourly telemetry datasets from the National Water Data Portal (`nwdp.nwic.gov.in`) + **India-WRIS** CGWB well-depth telemetry (when running on an Indian IP).
5. **Minerals:** Built-in verified **Maharashtra Mining Department** 36-district mineral-belt dataset (Coal, Manganese, Iron Ore, Limestone, Bauxite, Dolomite, Silica Sand across Vidarbha and Konkan/Western Maharashtra) + optional local **GSI Bhukosh** GeoJSON/Shapefile drop-in loader.
6. **Infrastructure (No Ownership Records):** **OpenStreetMap Overpass API** for National/State highways, expressways, railway lines/stations, power substations, hospitals, and MIDC industrial zones + **ISRO Bhuvan** `MH_LULC50K` built-up class.
7. **Forest:** Live **ISRO Bhuvan OGC WMS** (`lulc:MH_LULC50K_1516` & `1112`) for official forest cover classes + **OSM Overpass** for forests, wildlife sanctuaries, tiger reserves, and protected areas.
8. **Soil Type:** **ISRIC SoilGrids v2.0** (0–5 cm clay, sand, silt %, pH, organic carbon) mapped to Maharashtra soil classes (Black Cotton/Regur, Lateritic, Alluvial, Red/Loamy) + **Open-Meteo Soil** live moisture & temperature (0–9 cm).
9. **Surface Water:** **OSM Overpass** for rivers, streams, dams, reservoirs, lakes, canals, and wetlands + **ISRO Bhuvan** waterbody classification + India-WRIS reservoir links.
10. **Crops:** **data.gov.in** Maharashtra district crop production & daily **Agmarknet** mandi prices (optional free key) + **ISRO Bhuvan** cropland class + Kharif/Rabi agro-suitability inferred from rainfall, elevation, and soil profile.

*(Also include baseline geocoding via OpenStreetMap Nominatim and 5-point elevation/slope/aspect terrain analysis via Open-Meteo Copernicus DEM 90m / SRTM.)*

### 3. Technical Architecture & Project Structure
- **Stack:** Python 3.11+, `mcp[cli]` (`FastMCP`), `httpx` (async), `pydantic`, standard `stdio` transport (compatible with Claude Desktop, Cursor, and Windsurf).
- **Modular Layout:**
  - `src/maharashtra_geo_mcp/server.py` — FastMCP server & tool registration
  - `src/maharashtra_geo_mcp/clients/` — Independent async clients (`bhuvan.py`, `climate_air.py`, `soil_terrain.py`, `overpass.py`, `water_gsda.py`, `data_gov.py`)
  - `src/maharashtra_geo_mcp/data/mh_minerals.json` — Verified 36-district Maharashtra mineral belts
  - `src/maharashtra_geo_mcp/catalog.py` — Structured registry of all Indian ministries' free APIs, WMS layers, and portals
  - `src/maharashtra_geo_mcp/map_builder.py` — Self-contained Leaflet.js interactive HTML map generator
  - `tests/` — `pytest` suite with mocked HTTP responses
- **Resilience:** Run independent API calls concurrently (`asyncio.gather(..., return_exceptions=True)`), enforce per-provider timeouts, use Overpass fallback mirrors, and add an in-memory/SQLite TTL cache (24h for climate/soil/minerals, 1h for live AQI/wind/Overpass) so slow government servers never crash a tool call.

### 4. MCP Tools to Expose
- **10 focused tools:** `get_mh_aqi`, `get_mh_wind`, `get_mh_rainfall`, `get_mh_groundwater`, `get_mh_minerals`, `get_mh_infra`, `get_mh_forest`, `get_mh_soil`, `get_mh_surface_water`, `get_mh_crops`
- **Discovery & utility tools:** `geocode_maharashtra_area`, `list_gov_ministry_datasets`, `query_data_gov_in`, `load_local_geojson_layer` (for GSI Bhukosh / NDAP drop-ins)
- **Master tools:**
  - `get_maharashtra_area_profile(place_or_coords)` — Runs all 10 layers concurrently and returns one unified JSON geographical dossier.
  - `generate_maharashtra_map(place_or_coords, output_html_path)` — Generates the interactive map HTML file and returns its path + summary stats.

### 5. Interactive Map Requirements (`map_builder.py`)
- Clean, Apple-minimalist collapsible glass sidebar with 3 tabs: **Map Layers**, **10-Layer Geo Profile**, and **Gov Ministries & APIs**.
- **Base maps:** OpenStreetMap, Esri Satellite, OpenTopoMap, CartoDB Light.
- **Live WMS overlays:** Toggleable **ISRO Bhuvan 1:50K LULC (2015–16 & 2011–12)** with an opacity slider.
- **Toggleable markings:** Admin bounding box, 2 km radius ring, 5-point elevation/slope stencil, color-coded pins for surface water, forests/protected areas, infrastructure (highways/rail/hospitals/MIDC), groundwater stations, and district mineral/crop badges.
- **Interactive utilities:** Click anywhere on the map to inspect coordinates, plus a one-click **Export GeoJSON** button for QGIS.

### 6. CLI & Verification Criteria
- Support local CLI flags (`--test "Waksai, Maharashtra"` and `--map "Waksai, Maharashtra" out.html`) so everything can be tested without an MCP client.
- Validate live output and map generation across 3 contrasting Maharashtra regions:
  1. **Waksai / Pune** (Western Ghats — high monsoon, rolling terrain, urban-forest fringe)
  2. **Chandrapur** (Eastern Vidarbha — coal/limestone/iron mineral belt, dense forest)
  3. **Ratnagiri** (Konkan coast — lateritic soil, bauxite belt, coastal/high rainfall)
- Include ready-to-paste MCP client JSON configs for Claude Desktop and Cursor in `README.md`.