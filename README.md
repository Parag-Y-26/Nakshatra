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
| Groundwater | GSDA Maharashtra / CGWB aquifer registry | No (live telemetry requires Indian IP) | `cited` |
| Crops & Mandi | Agro-climatic rules + optional `DATA_GOV_IN_API_KEY` Agmarknet | Optional | `inferred` / `measured` |

## Attributions

- Base maps: Esri World Street / Imagery / Topo / Light Gray Canvas
- Government LULC WMS: ISRO Bhuvan NRSC (`lulc:MH_LULC50K_1516` & `1112`)
- Elevation, AQI, Wind & Soil Moisture: Open-Meteo (Copernicus DEM 90m / ECMWF CAMS)
- Rainfall & Wind Climatology: NASA Langley Research Center POWER Project
- Vector Features & Geocoding: © OpenStreetMap contributors (ODbL 1.0)
- Minerals & Soil Fallbacks: DGM Maharashtra, IBM Yearbook, GSI Bhukosh, NBSS&LUP
