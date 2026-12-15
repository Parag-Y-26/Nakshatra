export type LayerId =
  | 'aqi'
  | 'wind'
  | 'rainfall'
  | 'groundwater'
  | 'minerals'
  | 'infra'
  | 'forest'
  | 'soil'
  | 'surface_water'
  | 'crops';

export type LayerStatus = 'ok' | 'partial' | 'no_data' | 'skipped' | 'error' | 'timeout';

export type DataKind =
  | 'measured'
  | 'modeled'
  | 'climatology'
  | 'mapped'
  | 'cited'
  | 'inferred'
  | 'snapshot';

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export interface Provenance {
  source: string;
  url: string;
  kind: DataKind;
  retrieved_at: string;
  as_of: string | null;
  license: string;
  confidence: ConfidenceLevel;
  stale?: boolean;
}

export interface LayerResult<T = Record<string, unknown>> {
  layer: LayerId | 'terrain' | 'geocoding';
  status: LayerStatus;
  summary: string;
  value: T | null;
  provenance: Provenance;
  warnings: string[];
}

export interface PlaceCandidate {
  display_name: string;
  short_name: string;
  district: string;
  division: string;
  lat: number;
  lon: number;
  bbox: [number, number, number, number]; // [south, west, north, east]
  source: string;
  confidence: ConfidenceLevel;
}

export interface TerrainStencilPoint {
  label: 'center' | 'north' | 'south' | 'east' | 'west';
  lat: number;
  lon: number;
  elevation_m: number;
}

export interface TerrainValue {
  elevation_m: number;
  slope_deg: number;
  aspect_deg: number;
  aspect_cardinal: string;
  relief_m: number;
  stencil: TerrainStencilPoint[];
}

export interface AqiValue {
  eaqi: number | null;
  pm2_5: number | null;
  pm10: number | null;
  no2: number | null;
  o3: number | null;
  status_label: string;
  cpcb_station_note: string;
}

export interface WindValue {
  speed_10m_kmh: number | null;
  gusts_10m_kmh: number | null;
  direction_deg: number | null;
  speed_80m_kmh: number | null;
  climatology_ann_ms: number | null;
  climatology_ann_kmh?: number | null;
}

export interface RainfallValue {
  annual_mm: number;
  monsoon_mm: number;
  monsoon_pct: number;
  monthly_mm: number[];
  mean_temp_c: number | null;
  imd_district_normal_mm?: number | null;
  climatology_source?: string;
}

export interface GroundwaterValue {
  agency: string;
  aquifer: string;
  nearest_station: string | null;
  distance_km: number | null;
  water_level_mbgl: number | null;
  telemetry_available: boolean;
  reason?: string;
}

export interface MineralCitation {
  authority: string;
  document: string;
  url: string;
}

export interface MineralsValue {
  district: string;
  division: string;
  belt: string;
  minerals: string[];
  major_deposits: string[];
  notes: string;
  citations: MineralCitation[];
}

export interface FeaturePin {
  name: string;
  category: string;
  lat: number;
  lon: number;
  distance_km?: number;
  osm_id?: string;
  unnamed?: boolean;
  /** Real OSM way/relation coordinates as [lat, lon] pairs (polylines or closed polygon rings). */
  geometry?: Array<[number, number]>;
}

export interface InfraValue {
  summary: string;
  counts: {
    highways: number;
    railways: number;
    hospitals: number;
    substations: number;
    industrial: number;
  };
  bhuvan_class: string;
  features: FeaturePin[];
  truncated?: boolean;
  ownership_disclaimer: string;
}

export interface ForestValue {
  summary: string;
  protected_count: number;
  wooded_count: number;
  bhuvan_layer: string;
  wms_url: string;
  features: FeaturePin[];
  truncated?: boolean;
}

export interface SoilValue {
  inferred_class: string;
  texture_label: string;
  clay_pct: number | null;
  sand_pct: number | null;
  silt_pct: number | null;
  ph: number | null;
  soc_g_kg: number | null;
  moisture_m3_m3: number | null;
  temp_0cm_c: number | null;
  data_tier: 'soilgrids_v2' | 'district_fallback' | 'open_meteo_only';
}

export interface SurfaceWaterValue {
  summary: string;
  counts: {
    rivers_streams: number;
    dams_reservoirs: number;
    lakes_wetlands: number;
    canals: number;
  };
  basin_note: string;
  features: FeaturePin[];
  truncated?: boolean;
}

export interface CropsValue {
  dominant_crops: string[];
  kharif_suitable: string[];
  rabi_suitable: string[];
  season_summary: string;
  agro_climatic_zone: string;
  mandi_status: 'fetched' | 'skipped_no_key';
  mandi_records: Array<{
    market: string;
    commodity: string;
    min_price_inr_qtl?: number | null;
    max_price_inr_qtl?: number | null;
    modal_price_inr_qtl: number;
    arrival_date: string;
  }>;
}

export interface MapMarker {
  layer: LayerId;
  name: string;
  category: string;
  lat: number;
  lon: number;
  osm_id?: string;
  unnamed?: boolean;
  geometry?: Array<[number, number]>;
}

export interface WmsOverlayCapability {
  available: boolean;
  layer?: string;
  srs?: 'EPSG:3857' | 'EPSG:4326';
  version?: '1.1.1' | '1.3.0';
  error?: string;
}

export interface WmsCapabilitiesResponse {
  checked_at: string;
  stale: boolean;
  overlays: Record<string, WmsOverlayCapability>;
}

export interface DistrictSummary {
  district_id: string;
  district_name: string;
  division: string;
  resolution_method: 'polygon' | 'nearest_edge';
}

export interface AreaProfile {
  place: PlaceCandidate;
  district_summary?: DistrictSummary | null;
  is_snapshot?: boolean;
  snapshot_captured_at?: string;
  radius_km: number;
  generated_at: string;
  duration_ms: number;
  terrain: LayerResult<TerrainValue>;
  layers: {
    aqi: LayerResult<AqiValue>;
    wind: LayerResult<WindValue>;
    rainfall: LayerResult<RainfallValue>;
    groundwater: LayerResult<GroundwaterValue>;
    minerals: LayerResult<MineralsValue>;
    infra: LayerResult<InfraValue>;
    forest: LayerResult<ForestValue>;
    soil: LayerResult<SoilValue>;
    surface_water: LayerResult<SurfaceWaterValue>;
    crops: LayerResult<CropsValue>;
  };
  markers: MapMarker[];
  privacy_notice: string;
}

export interface GovDatasetEntry {
  id: string;
  name: string;
  ministry_or_agency: string;
  layers: string[];
  protocol: string;
  endpoint: string;
  key_required: boolean;
  key_env?: string;
  reliability: 'high' | 'medium' | 'low' | 'gated';
  license_and_terms: string;
  notes: string;
}

export interface ProbeResult {
  provider: string;
  endpoint: string;
  status: 'ok' | 'degraded' | 'unreachable' | 'skipped';
  latency_ms: number;
  detail: string;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  phase: 1 | 2 | 3 | 4;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface GeoJsonInspection {
  feature_count: number;
  geometry_types: Record<string, number>;
  property_keys: string[];
  bbox: [number, number, number, number] | null;
  within_maharashtra: boolean;
  warnings: string[];
}

export type SpatialGridLayer = 'aqi' | 'wind' | 'rainfall' | 'soil';

export interface LiveSpatialGridPoint {
  lat: number;
  lon: number;
  eaqi?: number | null;
  pm2_5?: number | null;
  wind_speed_kmh?: number | null;
  wind_dir_deg?: number | null;
  wind_gusts_kmh?: number | null;
  precip_mm_per_hr?: number | null;
  soil_moisture?: number | null;
  soil_temp_c?: number | null;
}

export interface LiveSpatialGrid {
  layer: SpatialGridLayer;
  bounds: { south: number; west: number; north: number; east: number };
  rows: number;
  cols: number;
  points: LiveSpatialGridPoint[];
  source: string;
  retrieved_at: string;
  live: boolean;
  stale: boolean;
}

