import type { LayerId } from '../types/geo';

export interface LayerApiOption {
  id: string;
  label: string;
  endpoint: string;
  keyRequired?: boolean;
  keyEnv?: string;
  status?: 'available' | 'unimplemented';
  note: string;
}

export interface LayerOverlaySpec {
  id: LayerId;
  label: string;
  color: string;
  mcpTool: string;
  overlayType: string;
  defaultApiId: string;
  apiOptions: LayerApiOption[];
}

export type ExtraOverlayId =
  | 'bhuvan_lulc_1516'
  | 'bhuvan_lulc_1112'
  | 'bhuvan_geomorphology'
  | 'bhuvan_wasteland'
  | 'esri_hillshade';

export interface ExtraOverlaySpec {
  id: ExtraOverlayId;
  label: string;
  agency: string;
  protocol: 'OGC WMS' | 'Tile Layer';
  url: string;
  wmsLayer?: string;
  relatedLayers: LayerId[];
  defaultOpacity: number;
}

export const EXTRA_OVERLAYS: ExtraOverlaySpec[] = [
  {
    id: 'bhuvan_lulc_1516',
    label: 'ISRO Bhuvan 1:50K LULC (2015–16)',
    agency: 'ISRO / NRSC Bhuvan',
    protocol: 'OGC WMS',
    url: 'https://bhuvan-vec2.nrsc.gov.in/bhuvan/lulc/wms',
    wmsLayer: 'lulc:MH_LULC50K_1516',
    relatedLayers: ['forest', 'crops', 'infra', 'surface_water'],
    defaultOpacity: 0.55,
  },
  {
    id: 'bhuvan_lulc_1112',
    label: 'ISRO Bhuvan 1:50K LULC (2011–12)',
    agency: 'ISRO / NRSC Bhuvan',
    protocol: 'OGC WMS',
    url: 'https://bhuvan-vec2.nrsc.gov.in/bhuvan/lulc/wms',
    wmsLayer: 'lulc:MH_LULC50K_1112',
    relatedLayers: ['forest', 'crops'],
    defaultOpacity: 0.5,
  },
  {
    id: 'bhuvan_geomorphology',
    label: 'ISRO Bhuvan Geomorphology 1:50K',
    agency: 'ISRO / GSI Bhuvan',
    protocol: 'OGC WMS',
    url: 'https://bhuvan-vec2.nrsc.gov.in/bhuvan/wms',
    wmsLayer: 'geomorphology:MH_GM50K_0506',
    relatedLayers: ['minerals', 'groundwater', 'soil'],
    defaultOpacity: 0.5,
  },
  {
    id: 'bhuvan_wasteland',
    label: 'ISRO Bhuvan Wasteland 1:50K',
    agency: 'ISRO / DoLR Bhuvan',
    protocol: 'OGC WMS',
    url: 'https://bhuvan-vec2.nrsc.gov.in/bhuvan/wms',
    wmsLayer: 'wasteland:MH_WL50K_1516',
    relatedLayers: ['soil', 'crops'],
    defaultOpacity: 0.5,
  },
  {
    id: 'esri_hillshade',
    label: 'Terrain Hillshade Relief',
    agency: 'Esri Elevation Service',
    protocol: 'Tile Layer',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}',
    relatedLayers: ['surface_water', 'forest', 'minerals'],
    defaultOpacity: 0.45,
  },
];

export const LAYER_OVERLAY_SPECS: Record<LayerId, LayerOverlaySpec> = {
  aqi: {
    id: 'aqi',
    label: 'AQI',
    color: '#dc2626',
    mcpTool: 'get_mh_aqi',
    overlayType: 'Modeled CAMS EAQI heatmap (~45 km grid) + iso-contours',
    defaultApiId: 'open_meteo_cams',
    apiOptions: [
      {
        id: 'open_meteo_cams',
        label: 'Open-Meteo Air Quality (CAMS)',
        endpoint: 'https://air-quality-api.open-meteo.com/v1/air-quality',
        note: 'Zero-key modeled PM2.5, PM10, NO2, O3, and EAQI (~0.4° / ~45 km CAMS grid).',
      },
      {
        id: 'cpcb_data_gov',
        label: 'CPCB Stations (data.gov.in)',
        endpoint: 'https://api.data.gov.in/resource/',
        keyRequired: true,
        keyEnv: 'DATA_GOV_IN_API_KEY',
        status: 'unimplemented',
        note: 'Not yet implemented; returns explicit provider_unavailable error if requested via MCP.',
      },
    ],
  },
  wind: {
    id: 'wind',
    label: 'Wind',
    color: '#0284c7',
    mcpTool: 'get_mh_wind',
    overlayType: 'Open-Meteo 10m wind streamlines + Beaufort barbs (km/h)',
    defaultApiId: 'open_meteo_nasa',
    apiOptions: [
      {
        id: 'open_meteo_nasa',
        label: 'Open-Meteo Forecast + NASA POWER',
        endpoint: 'https://api.open-meteo.com/v1/forecast',
        note: 'Zero-key live 10m/80m wind + 30-year climatology (all in km/h).',
      },
    ],
  },
  rainfall: {
    id: 'rainfall',
    label: 'Rainfall',
    color: '#2563eb',
    mcpTool: 'get_mh_rainfall',
    overlayType: 'IMD 1971–2020 (50-yr) district LPA (IDW) + separate live mm/h',
    defaultApiId: 'nasa_power',
    apiOptions: [
      {
        id: 'nasa_power',
        label: 'NASA POWER 30-Year Climatology',
        endpoint: 'https://power.larc.nasa.gov/api/temporal/climatology/point',
        note: 'Zero-key monthly precipitation normals and Jun–Sep share.',
      },
      {
        id: 'imd_warnings',
        label: 'IMD District Forecast',
        endpoint: 'https://mausam.imd.gov.in/',
        keyRequired: true,
        keyEnv: 'IMD_ENABLED',
        status: 'unimplemented',
        note: 'Not yet implemented; returns explicit provider_unavailable error if requested via MCP.',
      },
    ],
  },
  groundwater: {
    id: 'groundwater',
    label: 'Groundwater',
    color: '#0d9488',
    mcpTool: 'get_mh_groundwater',
    overlayType: 'CGWB/GSDA 36-district aquifer classification (no live telemetry)',
    defaultApiId: 'gsda_nwdp',
    apiOptions: [
      {
        id: 'gsda_nwdp',
        label: 'GSDA Maharashtra / CGWB Aquifer Registry',
        endpoint: 'https://nwdp.nwic.gov.in/',
        note: 'Regional aquifer classification only (no live well telemetry client implemented).',
      },
    ],
  },
  minerals: {
    id: 'minerals',
    label: 'Minerals',
    color: '#b45309',
    mcpTool: 'get_mh_minerals',
    overlayType: 'DGM/IBM/GSI cited mineral deposit sites & district reference belts',
    defaultApiId: 'dgm_ibm_gsi',
    apiOptions: [
      {
        id: 'dgm_ibm_gsi',
        label: 'DGM Maharashtra · IBM · GSI Registry',
        endpoint: 'https://mahadgm.gov.in/',
        note: 'Built-in 36-district source-cited mineral belt database.',
      },
    ],
  },
  infra: {
    id: 'infra',
    label: 'Infra (public)',
    color: '#4f46e5',
    mcpTool: 'get_mh_infra',
    overlayType: 'OSM mapped highways, rail, hospitals & substations (out geom)',
    defaultApiId: 'osm_overpass',
    apiOptions: [
      {
        id: 'osm_overpass',
        label: 'OSM Overpass + ISRO Bhuvan Built-up',
        endpoint: 'https://overpass-api.de/api/interpreter',
        note: 'Zero-key public civic & transport infrastructure (no 7/12 or PII).',
      },
    ],
  },
  forest: {
    id: 'forest',
    label: 'Forest',
    color: '#15803d',
    mcpTool: 'get_mh_forest',
    overlayType: 'OSM forest/park polygons + ISRO Bhuvan 1:50K LULC WMS + reserve points',
    defaultApiId: 'bhuvan_osm_forest',
    apiOptions: [
      {
        id: 'bhuvan_osm_forest',
        label: 'ISRO Bhuvan 1:50K LULC + OSM Overpass',
        endpoint: 'https://bhuvan-vec2.nrsc.gov.in/bhuvan/lulc/wms',
        note: 'Verified Bhuvan LULC WMS paired with OSM mapped forest/park polygons.',
      },
    ],
  },
  soil: {
    id: 'soil',
    label: 'Soil type',
    color: '#854d0e',
    mcpTool: 'get_mh_soil',
    overlayType: 'NBSS&LUP 36-district soil taxonomy hexes + optional live 0–1 cm moisture',
    defaultApiId: 'soilgrids_open_meteo',
    apiOptions: [
      {
        id: 'soilgrids_open_meteo',
        label: 'ISRIC SoilGrids v2.0 + Open-Meteo Soil',
        endpoint: 'https://rest.isric.org/soilgrids/v2.0/properties/query',
        note: '0–5 cm texture/pH/SOC with automatic 36-district fallback + separate live moisture toggle.',
      },
      {
        id: 'nbss_district',
        label: 'NBSS&LUP 36-District Fallback + Open-Meteo',
        endpoint: 'https://api.open-meteo.com/v1/forecast',
        note: 'Instant district soil profile without waiting on rate-limited SoilGrids.',
      },
    ],
  },
  surface_water: {
    id: 'surface_water',
    label: 'Surface water',
    color: '#0369a1',
    mcpTool: 'get_mh_surface_water',
    overlayType: 'OSM mapped waterways (out geom) + WRD major rivers & reservoirs',
    defaultApiId: 'osm_wris',
    apiOptions: [
      {
        id: 'osm_wris',
        label: 'OSM Overpass + India-WRIS Basin Registry',
        endpoint: 'https://overpass-api.de/api/interpreter',
        note: 'Zero-key waterbodies & drainage channels + river basin metadata.',
      },
    ],
  },
  crops: {
    id: 'crops',
    label: 'Crops',
    color: '#65a30d',
    mcpTool: 'get_mh_crops',
    overlayType: 'Heuristic agro-climatic suitability index (IMD + NBSS&LUP + rivers)',
    defaultApiId: 'agro_rules_agmarknet',
    apiOptions: [
      {
        id: 'agro_rules_agmarknet',
        label: 'Agro-Climatic Rules + Agmarknet (optional key)',
        endpoint: 'https://data.gov.in/',
        note: 'Inferred Kharif/Rabi suitability enriched with Agmarknet when key is set.',
      },
    ],
  },
};
