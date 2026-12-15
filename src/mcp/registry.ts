import type { McpToolDefinition } from '../types/geo';
import { GOV_DATASET_CATALOG } from './catalog';
import {
  fetchDemElevationGrid,
  fetchNasaPowerClimatology,
  fetchOpenMeteoWeather,
  fetchOverpassCombined,
  geocodeMaharashtra,
  probeAllProviders,
  queryDataGovIn,
} from './clients';
import { resolveDistrict } from './geo';
import { generateOpenScadTerrainExport } from './terrain3d';
import {
  buildAqiLayer,
  buildAreaProfile,
  buildCropsLayer,
  buildForestLayer,
  buildGroundwaterLayer,
  buildInfraLayer,
  buildMineralsLayer,
  buildRainfallLayer,
  buildSoilLayer,
  buildSurfaceWaterLayer,
  buildTerrainLayer,
  buildWindLayer,
  resolvePlace,
} from './layers';
import { inspectGeoJsonPayload } from './mapBuilder';
import { generateStandaloneMapHtml } from './standaloneMapHtml';

const PLACE_SCHEMA = {
  place_or_coords: {
    type: 'string',
    description: 'Maharashtra village, town, district, 6-digit PIN, or "lat,lon" coordinate pair.',
  },
  radius_km: {
    type: 'number',
    description: 'Search radius in kilometers (default 2, range 0.5–15).',
    default: 2,
  },
  detail: {
    type: 'boolean',
    description: 'Return expanded feature arrays instead of compact LLM summary (default false).',
    default: false,
  },
  provider: {
    type: 'string',
    description: 'Optional provider override id for supported layers.',
  },
};

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'get_maharashtra_area_profile',
    description:
      'Runs all 10 environmental/physical/infrastructure layers + 5-point DEM terrain concurrently for any Maharashtra place or coordinate, returning one provenance-tagged JSON dossier.',
    phase: 1,
    inputSchema: { type: 'object', properties: PLACE_SCHEMA, required: ['place_or_coords'] },
  },
  {
    name: 'geocode_maharashtra_area',
    description:
      'Resolves a Maharashtra place name, 6-digit PIN code, or lat,lon pair into disambiguated candidates with district, division, and bounding box.',
    phase: 1,
    inputSchema: {
      type: 'object',
      properties: {
        place_or_coords: PLACE_SCHEMA.place_or_coords,
        radius_km: PLACE_SCHEMA.radius_km,
      },
      required: ['place_or_coords'],
    },
  },
  {
    name: 'get_mh_terrain',
    description: '5-point Copernicus DEM 90m elevation, slope (degrees), aspect, and local relief.',
    phase: 1,
    inputSchema: { type: 'object', properties: PLACE_SCHEMA, required: ['place_or_coords'] },
  },
  {
    name: 'get_mh_aqi',
    description: 'Air Quality (EAQI, PM2.5, PM10, NO2, O3) via Open-Meteo CAMS with provenance warnings.',
    phase: 1,
    inputSchema: { type: 'object', properties: PLACE_SCHEMA, required: ['place_or_coords'] },
  },
  {
    name: 'get_mh_wind',
    description: 'Live 10m & 80m wind speed, gusts, direction (Open-Meteo) + 30-yr NASA POWER climatology.',
    phase: 1,
    inputSchema: { type: 'object', properties: PLACE_SCHEMA, required: ['place_or_coords'] },
  },
  {
    name: 'get_mh_rainfall',
    description: '30-year monthly rainfall normals, Jun–Sep monsoon share, and mean temperature via NASA POWER.',
    phase: 1,
    inputSchema: { type: 'object', properties: PLACE_SCHEMA, required: ['place_or_coords'] },
  },
  {
    name: 'get_mh_groundwater',
    description: 'GSDA Maharashtra / CGWB regional aquifer classification and best-effort telemetry status.',
    phase: 3,
    inputSchema: { type: 'object', properties: PLACE_SCHEMA, required: ['place_or_coords'] },
  },
  {
    name: 'get_mh_minerals',
    description: 'Cited 36-district Maharashtra mineral belts and major deposits (DGM, IBM, GSI).',
    phase: 1,
    inputSchema: { type: 'object', properties: PLACE_SCHEMA, required: ['place_or_coords'] },
  },
  {
    name: 'get_mh_infra',
    description: 'Public highways, railways, hospitals, substations, and MIDC industrial zones (strictly no 7/12 or ownership PII).',
    phase: 1,
    inputSchema: { type: 'object', properties: PLACE_SCHEMA, required: ['place_or_coords'] },
  },
  {
    name: 'get_mh_forest',
    description: 'OSM forests, sanctuaries, and protected areas + ISRO Bhuvan 1:50K LULC WMS overlay metadata.',
    phase: 1,
    inputSchema: { type: 'object', properties: PLACE_SCHEMA, required: ['place_or_coords'] },
  },
  {
    name: 'get_mh_soil',
    description: 'SoilGrids v2.0 0–5 cm texture/pH/SOC with NBSS&LUP 36-district fallback, Open-Meteo live soil moisture, and inferred regional class.',
    phase: 4,
    inputSchema: { type: 'object', properties: PLACE_SCHEMA, required: ['place_or_coords'] },
  },
  {
    name: 'get_mh_surface_water',
    description: 'Rivers, streams, dams, reservoirs, lakes, wetlands, and canals from OSM Overpass + river basin registry.',
    phase: 1,
    inputSchema: { type: 'object', properties: PLACE_SCHEMA, required: ['place_or_coords'] },
  },
  {
    name: 'get_mh_crops',
    description: 'Inferred Kharif/Rabi agro-climatic suitability plus optional data.gov.in Agmarknet daily mandi prices.',
    phase: 3,
    inputSchema: { type: 'object', properties: PLACE_SCHEMA, required: ['place_or_coords'] },
  },
  {
    name: 'generate_maharashtra_map',
    description: 'Builds a self-contained interactive Leaflet HTML map with embedded GeoJSON and Bhuvan WMS overlay.',
    phase: 2,
    inputSchema: {
      type: 'object',
      properties: {
        place_or_coords: PLACE_SCHEMA.place_or_coords,
        radius_km: PLACE_SCHEMA.radius_km,
      },
      required: ['place_or_coords'],
    },
  },
  {
    name: 'list_gov_ministry_datasets',
    description: 'Returns the structured catalog of free Indian government & open geospatial APIs, WMS layers, licenses, and reliability notes.',
    phase: 3,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'query_data_gov_in',
    description: 'Queries an official api.data.gov.in resource ID when DATA_GOV_IN_API_KEY is configured; returns typed skipped status when unset.',
    phase: 3,
    inputSchema: {
      type: 'object',
      properties: {
        resource_id: { type: 'string', description: 'Official data.gov.in resource UUID.' },
        filters: { type: 'object', description: 'Optional key-value query filters.' },
        limit: { type: 'number', description: 'Max records (1–50, default 10).' },
      },
      required: ['resource_id'],
    },
  },
  {
    name: 'load_local_geojson_layer',
    description: 'Validates and summarizes a user-supplied GSI Bhukosh or NDAP GeoJSON FeatureCollection with automatic PII field stripping.',
    phase: 3,
    inputSchema: {
      type: 'object',
      properties: {
        geojson: { type: 'object', description: 'GeoJSON FeatureCollection or Feature object.' },
      },
      required: ['geojson'],
    },
  },
  {
    name: 'get_terrain_3d_model',
    description:
      'Samples a high-resolution AWS Mapzen Terrarium DEM elevation grid (default 96x96, up to 192x192, <= ~30m ground resolution) around any Maharashtra location and returns real relief statistics plus an executable OpenSCAD (.scad + .dat) solid terrain export.',
    phase: 2,
    inputSchema: {
      type: 'object',
      properties: {
        place_or_coords: PLACE_SCHEMA.place_or_coords,
        radius_km: {
          type: 'number',
          description: 'Half-width of the 3D terrain block in km (default 4, range 0.5–15).',
          default: 4,
        },
        grid_size: {
          type: 'number',
          description: 'Output DEM grid samples per side (default 96, range 16–192).',
          default: 96,
        },
        exaggeration: {
          type: 'number',
          description: 'Vertical elevation exaggeration multiplier (default 2.4, range 1–5).',
          default: 2.4,
        },
      },
      required: ['place_or_coords'],
    },
  },
  {
    name: 'probe_providers',
    description:
      'Probes upstream Maharashtra geospatial API providers and reports reachability, latency, and configuration status.',
    phase: 1,
    inputSchema: { type: 'object', properties: {} },
  },
];

export async function executeMcpTool(
  toolName: string,
  args: Record<string, unknown> = {}
): Promise<unknown> {
  const placeOrCoords =
    typeof args.place_or_coords === 'string' && args.place_or_coords.trim()
      ? args.place_or_coords.trim()
      : 'Waksai, Maharashtra';
  const radiusKm =
    typeof args.radius_km === 'number' && Number.isFinite(args.radius_km) ? args.radius_km : 2;
  const detail = Boolean(args.detail);

  switch (toolName) {
    case 'get_maharashtra_area_profile':
      return buildAreaProfile(placeOrCoords, radiusKm, detail);

    case 'geocode_maharashtra_area':
      return geocodeMaharashtra(placeOrCoords, radiusKm);

    case 'get_mh_terrain': {
      const { place } = await resolvePlace(placeOrCoords, radiusKm);
      return { place, result: await buildTerrainLayer(place) };
    }

    case 'get_mh_aqi': {
      const { place } = await resolvePlace(placeOrCoords, radiusKm);
      if (args.provider === 'cpcb_data_gov') {
        const now = new Date().toISOString();
        return {
          place,
          error: 'provider_unavailable',
          provider_unavailable: true,
          requested_provider: 'cpcb_data_gov',
          message: 'CPCB station provider (cpcb_data_gov) is not implemented.',
          result: {
            layer: 'aqi',
            status: 'error',
            value: null,
            summary: 'Provider cpcb_data_gov is unavailable (not implemented).',
            provenance: {
              source: 'CPCB Stations (data.gov.in)',
              url: 'https://api.data.gov.in/resource/',
              kind: 'measured',
              retrieved_at: now,
              as_of: now,
              license: 'Government Open Data License — India (GODL)',
              confidence: 'low',
            },
            warnings: ['provider_unavailable: cpcb_data_gov client is not implemented.'],
          },
        };
      }
      const aqiRes = await buildAqiLayer(place);
      return { place, result: aqiRes };
    }

    case 'get_mh_wind': {
      const { place } = await resolvePlace(placeOrCoords, radiusKm);
      const [wxR, nasaR] = await Promise.allSettled([
        fetchOpenMeteoWeather(place.lat, place.lon),
        fetchNasaPowerClimatology(place.lat, place.lon),
      ]);
      return {
        place,
        result: buildWindLayer(
          wxR.status === 'fulfilled' ? wxR.value : null,
          nasaR.status === 'fulfilled' ? nasaR.value : null
        ),
      };
    }

    case 'get_mh_rainfall': {
      const { place } = await resolvePlace(placeOrCoords, radiusKm);
      if (args.provider === 'imd_warnings') {
        const now = new Date().toISOString();
        return {
          place,
          error: 'provider_unavailable',
          provider_unavailable: true,
          requested_provider: 'imd_warnings',
          message: 'IMD district forecast provider (imd_warnings) is not implemented.',
          result: {
            layer: 'rainfall',
            status: 'error',
            value: null,
            summary: 'Provider imd_warnings is unavailable (not implemented).',
            provenance: {
              source: 'India Meteorological Department (IMD)',
              url: 'https://mausam.imd.gov.in/',
              kind: 'measured',
              retrieved_at: now,
              as_of: now,
              license: 'IMD Attribution Required',
              confidence: 'low',
            },
            warnings: ['provider_unavailable: imd_warnings client is not implemented.'],
          },
        };
      }
      const nasa = await fetchNasaPowerClimatology(place.lat, place.lon).catch(() => null);
      const resolvedDist = resolveDistrict(place.lat, place.lon);
      const rainRes = buildRainfallLayer(nasa, false, resolvedDist?.district.id ?? null);
      return { place, result: rainRes };
    }

    case 'get_mh_groundwater': {
      const { place } = await resolvePlace(placeOrCoords, radiusKm);
      return { place, result: buildGroundwaterLayer(place) };
    }

    case 'get_mh_minerals': {
      const { place } = await resolvePlace(placeOrCoords, radiusKm);
      return { place, result: buildMineralsLayer(place) };
    }

    case 'get_mh_infra': {
      const { place } = await resolvePlace(placeOrCoords, radiusKm);
      const op = await fetchOverpassCombined(place.lat, place.lon, radiusKm).catch(() => null);
      return { place, result: buildInfraLayer(op) };
    }

    case 'get_mh_forest': {
      const { place } = await resolvePlace(placeOrCoords, radiusKm);
      const op = await fetchOverpassCombined(place.lat, place.lon, radiusKm).catch(() => null);
      return { place, result: buildForestLayer(op) };
    }

    case 'get_mh_soil': {
      const { place } = await resolvePlace(placeOrCoords, radiusKm);
      const wx = await fetchOpenMeteoWeather(place.lat, place.lon).catch(() => null);
      const providerMode =
        args.provider === 'nbss_district' ? 'nbss_district' : 'soilgrids_open_meteo';
      return { place, result: await buildSoilLayer(place, wx, providerMode) };
    }

    case 'get_mh_surface_water': {
      const { place } = await resolvePlace(placeOrCoords, radiusKm);
      const op = await fetchOverpassCombined(place.lat, place.lon, radiusKm).catch(() => null);
      return { place, result: buildSurfaceWaterLayer(place, op) };
    }

    case 'get_mh_crops': {
      const { place } = await resolvePlace(placeOrCoords, radiusKm);
      const [nasaR, terrainR] = await Promise.allSettled([
        fetchNasaPowerClimatology(place.lat, place.lon),
        buildTerrainLayer(place),
      ]);
      const annualMm = nasaR.status === 'fulfilled' ? nasaR.value.data.annual_mm : 1100;
      const monsoonPct = nasaR.status === 'fulfilled' ? nasaR.value.data.monsoon_pct : 85;
      const elevM =
        terrainR.status === 'fulfilled' ? (terrainR.value.value?.elevation_m ?? 400) : 400;
      return { place, result: await buildCropsLayer(place, annualMm, monsoonPct, elevM) };
    }

    case 'generate_maharashtra_map': {
      const profile = await buildAreaProfile(placeOrCoords, radiusKm, false);
      const html = generateStandaloneMapHtml(profile);
      return {
        place: profile.place,
        html_bytes: Buffer.byteLength(html, 'utf8'),
        marker_count: profile.markers.length,
        download_endpoint: `/api/map/html`,
        summary: `Generated self-contained Leaflet HTML map (${Math.round(
          Buffer.byteLength(html, 'utf8') / 1024
        )} KB) for ${profile.place.short_name}.`,
      };
    }

    case 'list_gov_ministry_datasets':
      return {
        total_sources: GOV_DATASET_CATALOG.length,
        zero_key_sources: GOV_DATASET_CATALOG.filter((d) => !d.key_required).length,
        datasets: GOV_DATASET_CATALOG,
      };

    case 'query_data_gov_in': {
      const resourceId = typeof args.resource_id === 'string' ? args.resource_id.trim() : '';
      if (!resourceId) {
        return {
          status: 'error',
          summary: 'resource_id is required',
        };
      }
      const filters: Record<string, string> = {};
      if (args.filters && typeof args.filters === 'object' && !Array.isArray(args.filters)) {
        for (const [k, v] of Object.entries(args.filters as Record<string, unknown>)) {
          if (typeof v === 'string') filters[k] = v;
        }
      }
      const limit = typeof args.limit === 'number' ? args.limit : 10;
      const res = await queryDataGovIn(resourceId, filters, limit);
      return {
        status: res.skipped ? 'skipped' : 'ok',
        ...res,
      };
    }

    case 'load_local_geojson_layer': {
      const { inspection } = inspectGeoJsonPayload(args.geojson);
      return {
        status: 'ok',
        summary: `Validated ${inspection.feature_count} GeoJSON features.`,
        inspection,
      };
    }

    case 'probe_providers':
      return { providers: await probeAllProviders() };

    case 'get_terrain_3d_model': {
      const { place } = await resolvePlace(placeOrCoords, radiusKm);
      const gridRadius =
        typeof args.radius_km === 'number' && Number.isFinite(args.radius_km) ? args.radius_km : 4;
      const gridSize =
        typeof args.grid_size === 'number' && Number.isFinite(args.grid_size)
          ? Math.max(16, Math.min(192, Math.round(args.grid_size)))
          : 96;
      const exag =
        typeof args.exaggeration === 'number' && Number.isFinite(args.exaggeration)
          ? Math.max(1, Math.min(5, args.exaggeration))
          : 2.4;
      const grid = await fetchDemElevationGrid(
        place.lat,
        place.lon,
        gridRadius,
        place.short_name,
        place.district,
        gridSize
      );
      const openscad = generateOpenScadTerrainExport(grid, exag, 120);
      return {
        place,
        grid,
        openscad_script: openscad.scad,
        openscad_heightmap_dat: openscad.dat,
        openscad_meta: {
          scad_filename: openscad.scadFilename,
          dat_filename: openscad.datFilename,
          rows: openscad.rows,
          cols: openscad.cols,
          spacing_m: openscad.spacing_m,
          zoom: grid.zoom ?? null,
          tile_count: grid.tile_count ?? null,
          model_width_mm: openscad.modelWidthMm,
          plinth_height_mm: openscad.plinthHeightMm,
        },
        download_endpoint: `/api/terrain-grid?lat=${place.lat}&lon=${place.lon}&radius_km=${gridRadius}&grid_size=${gridSize}`,
        summary: `Built ${grid.rows}x${grid.cols} Terrarium DEM terrain model (${grid.spacing_m}m spacing, z=${grid.zoom ?? 'n/a'}, ${grid.tile_count ?? 0} tiles) for ${place.short_name} (${grid.min_m}m–${grid.max_m}m, relief ${grid.relief_m}m).`,
      };
    }

    default:
      throw new Error(`Unknown MCP tool: ${toolName}`);
  }
}

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export async function handleMcpJsonRpc(
  body: JsonRpcRequest
): Promise<Record<string, unknown> | null> {
  const isNotification =
    !Object.prototype.hasOwnProperty.call(body, 'id') || body.id === undefined;
  const id = body.id ?? null;
  const method = body.method ?? '';

  // JSON-RPC 2.0 notifications omit `id` and must receive no JSON-RPC response body (HTTP 202).
  if (isNotification) {
    return null;
  }

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: { tools: { listChanged: false } },
        serverInfo: {
          name: 'maharashtra-geo-mcp',
          version: '0.1.0',
        },
      },
    };
  }

  if (method === 'notifications/initialized' || method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: MCP_TOOLS.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        })),
      },
    };
  }

  if (method === 'tools/call') {
    const params = body.params ?? {};
    const name = typeof params.name === 'string' ? params.name : '';
    const args =
      params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};
    try {
      const data = await executeMcpTool(name, args);
      const isProviderErr = Boolean(
        data &&
          typeof data === 'object' &&
          'provider_unavailable' in data &&
          (data as { provider_unavailable?: boolean }).provider_unavailable
      );
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
          structuredContent: data,
          isError: isProviderErr,
        },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: err instanceof Error ? err.message : 'Tool execution error',
            },
          ],
          isError: true,
        },
      };
    }
  }

  return {
    jsonrpc: '2.0',
    id,
    error: {
      code: -32601,
      message: `Method not found: ${method}`,
    },
  };
}
