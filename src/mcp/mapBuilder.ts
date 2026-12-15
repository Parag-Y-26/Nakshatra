import type { AreaProfile, GeoJsonInspection, LayerId } from '../types/geo';
import { isWithinMaharashtraBounds } from './geo';

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safeEmbedJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export interface GeoJsonFeature {
  type: 'Feature';
  properties: Record<string, unknown>;
  geometry: {
    type: string;
    coordinates: unknown;
  };
}

export interface GeoJsonFeatureCollection {
  type: 'FeatureCollection';
  metadata?: Record<string, unknown>;
  features: GeoJsonFeature[];
}

export function buildProfileGeoJson(
  profile: AreaProfile,
  enabledLayers?: Record<LayerId, boolean>,
  customFeatures?: GeoJsonFeature[]
): GeoJsonFeatureCollection {
  const features: GeoJsonFeature[] = [
    {
      type: 'Feature',
      properties: {
        kind: 'center',
        name: profile.place.short_name,
        district: profile.place.district,
        division: profile.place.division,
        elevation_m: profile.terrain.value?.elevation_m ?? null,
        slope_deg: profile.terrain.value?.slope_deg ?? null,
        aqi_eaqi: profile.layers.aqi.value?.eaqi ?? null,
        annual_rainfall_mm: profile.layers.rainfall.value?.annual_mm ?? null,
        mineral_belt: profile.layers.minerals.value?.belt ?? null,
        privacy_notice: profile.privacy_notice,
      },
      geometry: {
        type: 'Point',
        coordinates: [profile.place.lon, profile.place.lat],
      },
    },
  ];

  // 5-point elevation stencil
  for (const pt of profile.terrain.value?.stencil ?? []) {
    features.push({
      type: 'Feature',
      properties: {
        kind: 'terrain_stencil',
        stencil_point: pt.label,
        elevation_m: pt.elevation_m,
      },
      geometry: {
        type: 'Point',
        coordinates: [pt.lon, pt.lat],
      },
    });
  }

  // Layer feature pins
  for (const m of profile.markers) {
    if (enabledLayers && !enabledLayers[m.layer]) continue;
    features.push({
      type: 'Feature',
      properties: {
        kind: 'layer_marker',
        layer: m.layer,
        name: m.name,
        category: m.category,
      },
      geometry: {
        type: 'Point',
        coordinates: [m.lon, m.lat],
      },
    });
  }

  // Optional GSI Bhukosh / NDAP local GeoJSON drop-in features
  if (Array.isArray(customFeatures)) {
    for (const f of customFeatures.slice(0, 500)) {
      features.push(f);
    }
  }

  return {
    type: 'FeatureCollection',
    metadata: {
      generator: 'Maharashtra Geo-Intelligence MCP',
      generated_at: profile.generated_at,
      district: profile.place.district,
      radius_km: profile.radius_km,
      privacy_notice: profile.privacy_notice,
    },
    features,
  };
}

function collectCoords(coords: unknown, out: Array<[number, number]>): void {
  if (!Array.isArray(coords)) return;
  if (
    coords.length >= 2 &&
    typeof coords[0] === 'number' &&
    typeof coords[1] === 'number'
  ) {
    out.push([coords[0], coords[1]]);
    return;
  }
  for (const item of coords) {
    collectCoords(item, out);
  }
}

export function inspectGeoJsonPayload(raw: unknown): {
  inspection: GeoJsonInspection;
  normalized: GeoJsonFeatureCollection;
} {
  if (!raw || typeof raw !== 'object') {
    throw new Error('GeoJSON payload must be a JSON object');
  }
  const obj = raw as Record<string, unknown>;
  let rawFeatures: unknown[] = [];
  if (obj.type === 'FeatureCollection' && Array.isArray(obj.features)) {
    rawFeatures = obj.features;
  } else if (obj.type === 'Feature' && obj.geometry) {
    rawFeatures = [obj];
  } else {
    throw new Error('Unsupported GeoJSON type; provide a FeatureCollection or Feature');
  }

  const maxFeatures = 1000;
  const warnings: string[] = [];
  if (rawFeatures.length > maxFeatures) {
    warnings.push(`Truncated to first ${maxFeatures} features for interactive performance.`);
  }

  const geometryTypes: Record<string, number> = {};
  const propKeys = new Set<string>();
  const normalizedFeatures: GeoJsonFeature[] = [];
  let minLon = Number.POSITIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;

  for (const item of rawFeatures.slice(0, maxFeatures)) {
    if (!item || typeof item !== 'object') continue;
    const f = item as Record<string, unknown>;
    const geom = f.geometry as { type?: string; coordinates?: unknown } | null | undefined;
    if (!geom || typeof geom.type !== 'string' || !('coordinates' in geom)) continue;

    geometryTypes[geom.type] = (geometryTypes[geom.type] ?? 0) + 1;

    const props: Record<string, unknown> = {};
    if (f.properties && typeof f.properties === 'object' && !Array.isArray(f.properties)) {
      for (const [k, v] of Object.entries(f.properties as Record<string, unknown>)) {
        // Guard against accidental PII / 7-12 fields in user drop-ins
        if (/owner|khata|gat_owner|aadhaar|mobile|phone|email/i.test(k)) {
          warnings.push(`Omitted sensitive property "${k}" per no-PII policy.`);
          continue;
        }
        propKeys.add(k);
        props[k] = v;
      }
    }

    const pts: Array<[number, number]> = [];
    collectCoords(geom.coordinates, pts);
    for (const [lon, lat] of pts) {
      if (Number.isFinite(lon) && Number.isFinite(lat)) {
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }
    }

    normalizedFeatures.push({
      type: 'Feature',
      properties: props,
      geometry: {
        type: geom.type,
        coordinates: geom.coordinates,
      },
    });
  }

  if (normalizedFeatures.length === 0) {
    throw new Error('GeoJSON contained zero valid geometry features');
  }

  const bbox: [number, number, number, number] | null =
    Number.isFinite(minLat) && Number.isFinite(minLon)
      ? [
          Math.round(minLat * 100000) / 100000,
          Math.round(minLon * 100000) / 100000,
          Math.round(maxLat * 100000) / 100000,
          Math.round(maxLon * 100000) / 100000,
        ]
      : null;

  const withinMh = bbox
    ? isWithinMaharashtraBounds((bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2)
    : false;
  if (bbox && !withinMh) {
    warnings.push('Uploaded GeoJSON centroid lies outside Maharashtra bounds.');
  }

  return {
    inspection: {
      feature_count: normalizedFeatures.length,
      geometry_types: geometryTypes,
      property_keys: Array.from(propKeys).slice(0, 25),
      bbox,
      within_maharashtra: withinMh,
      warnings: Array.from(new Set(warnings)),
    },
    normalized: {
      type: 'FeatureCollection',
      features: normalizedFeatures,
    },
  };
}
