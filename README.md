# Maharashtra Geo-Intelligence MCP

A zero-key-by-default geospatial Model Context Protocol (MCP) server and interactive Cartographic Daylight inspector for all **36 districts of Maharashtra**.

Every layer returns a provenance-tagged envelope (`source`, `url`, `kind`, `retrieved_at`, `as_of`, `license`, `confidence`, `warnings`) and strictly excludes private land records (no 7/12 extracts, sale deeds, owner names, or PII).

## MCP Endpoint & Client Configuration

This server exposes a standard **MCP JSON-RPC 2.0 Streamable HTTP** endpoint at `/mcp` (`initialize`, `tools/list`, `tools/call`).

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "maharashtra-geo": {
      "url": "http://localhost:3000/mcp"
    }
  }
}
```

### Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "maharashtra-geo": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://localhost:3000/mcp"]
    }
  }
}
```

## Development, Testing & Production

```bash
npm ci               # Clean install from lockfile
npm run lint         # TypeScript type-check (tsc --noEmit)
npm test             # Run all node:test unit tests
npm run dev          # Development server with Vite middleware
npm run build        # Build frontend (dist/) + server bundle (dist-server/server.js)
NODE_ENV=production npm start  # Run production server serving dist/
```

## Required & Optional Environment Variables

- `VITE_GOOGLE_MAPS_API_KEY` (**required for the web UI**): Google Maps JavaScript API key used by the interactive map canvas.
- `VITE_GOOGLE_MAPS_MAP_ID` *(optional)*: Google Maps Map ID for cloud styling / Advanced Markers.
- `NOMINATIM_USER_AGENT` (**recommended / required per OSM Nominatim Usage Policy**): Identify your application and a real contact email or project URL (e.g. `my-app/1.0 (contact@yourdomain.org)`). The server logs a startup warning if unset.
- `DATA_GOV_IN_API_KEY` *(optional)*: Enables live Agmarknet mandi price queries and `query_data_gov_in`.

## Local Network Security (`HOST` & `ALLOWED_ORIGINS`)

To protect local MCP and REST endpoints (`/mcp` and `/api/*`) from DNS-rebinding and unauthorized cross-origin requests:

- **Loopback binding by default**: The server binds to `127.0.0.1` on `PORT` (`3000` by default). Set `HOST=0.0.0.0` in your environment to opt into listening on all network interfaces (for containers or LAN access).
- **Origin & Host validation**: Requests to `/mcp` and `/api/*` validate the `Host` header and (when present) the `Origin` header. `localhost`, `127.0.0.1`, and `[::1]` are allowed by default; untrusted origins (such as `Origin: http://evil.example`) are rejected with `403 Forbidden`.
- **Custom origins**: Set a comma-separated `ALLOWED_ORIGINS` environment variable (e.g. `ALLOWED_ORIGINS=https://geo.example.com,http://192.168.1.50:3000`) to permit additional origins and hostnames. See `.env.example`.

## Zero-Key Capability Table

| Layer | Primary Source | Key Required | Kind |
|---|---|---|---|
| Geocoding | OSM Nominatim + India Post PIN + 36-district fallback | No | `mapped` |
| Terrain (5-point stencil) | Open-Meteo Copernicus DEM 90m | No | `modeled` |
| AQI | Open-Meteo Air Quality (CAMS) | No | `modeled` |
| Wind | Open-Meteo 10m/80m + NASA POWER 30-yr | No | `modeled` / `climatology` |
| Rainfall & Monsoon | NASA POWER monthly normals | No | `climatology` |
| Minerals (36 districts) | Built-in DGM / IBM / GSI cited registry | No | `cited` |
| Infrastructure (public) | OSM Overpass (combined query + mirrors) | No | `mapped` |
| Forest | OSM Overpass + ISRO Bhuvan 1:50K LULC WMS | No | `mapped` |
| Surface Water | OSM Overpass + India-WRIS basin registry | No | `mapped` |
| Soil Type | ISRIC SoilGrids v2.0 + NBSS&LUP 36-district fallback + Open-Meteo | No | `inferred` |
| Groundwater | GSDA Maharashtra / CGWB aquifer registry | No (cited registry; no live telemetry client implemented) | `cited` |
| Crops & Mandi | Agro-climatic rules + optional `DATA_GOV_IN_API_KEY` Agmarknet | Optional | `inferred` / `measured` |

## Attributions

- Interactive Web UI Base Map: Google Maps JavaScript API (`VITE_GOOGLE_MAPS_API_KEY` required); Standalone HTML Export: bundled Leaflet with Esri / OSM tile layers
- Government LULC WMS: ISRO Bhuvan NRSC (`lulc:MH_LULC50K_1516` & `1112`)
- Elevation, AQI, Wind & Soil Moisture: Open-Meteo (Copernicus DEM 90m / ECMWF CAMS)
- Rainfall & Wind Climatology: NASA Langley Research Center POWER Project
- Vector Features & Geocoding: © OpenStreetMap contributors (ODbL 1.0)
- Maharashtra 36-District Boundaries (`src/mcp/data/mhDistrictBoundaries.json`): geoBoundaries gbOpen IND ADM2 (2021, Pathways Data Pvt. Ltd. / lgdirectory.gov.in), licensed under Open Data Commons Open Database License 1.0 (ODbL 1.0), retrieved 2026-12-13.
- Maharashtra State Outline (`MAHARASHTRA_POLYGON` in `src/mcp/data/mhGeoAtlas.ts`): geoBoundaries gbOpen IND ADM1, Creative Commons Attribution 2.5 India (CC BY 2.5 IN).
- Minerals & Soil Fallbacks: DGM Maharashtra, IBM Yearbook, GSI Bhukosh, NBSS&LUP
