import type { AreaProfile, GeoJsonInspection, LayerId } from '../types/geo';
import { isWithinMaharashtraBounds } from './geo';
import { LAYER_META } from './presets';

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

export function generateStandaloneMapHtml(profile: AreaProfile): string {
  const title = escapeHtml(`${profile.place.short_name} — Maharashtra Geo-Intelligence MCP`);
  const geoJson = buildProfileGeoJson(profile);
  const embeddedProfile = safeEmbedJson({
    place: profile.place,
    radius_km: profile.radius_km,
    terrain: profile.terrain,
    layers: profile.layers,
    markers: profile.markers,
    layerMeta: LAYER_META,
    geoJson,
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${title}</title>
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<style>
  :root { --bg:#f4f4f1; --surface:rgba(255,255,255,0.95); --ink:#141619; --muted:#6c7380; --accent:#1d4ed8; --border:rgba(20,22,25,0.12); }
  * { box-sizing:border-box; margin:0; padding:0; }
  html,body,#map { height:100%; width:100%; font-family:system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--ink); }
  .hud { position:fixed; top:14px; left:14px; z-index:900; max-width:360px; background:var(--surface); border:1px solid var(--border); border-radius:14px; padding:14px 16px; box-shadow:0 12px 30px rgba(20,22,25,0.12); backdrop-filter:blur(14px); }
  .hud h1 { font-size:15px; font-weight:600; margin-bottom:4px; }
  .hud p { font-size:12px; color:var(--muted); line-height:1.45; }
  .meta { margin-top:10px; display:grid; grid-template-columns:1fr 1fr; gap:8px; font-size:12px; font-variant-numeric:tabular-nums; }
  .tile { background:#f2f2ee; padding:8px; border-radius:8px; }
  .tile b { display:block; font-size:14px; margin-top:2px; }
  .actions { margin-top:10px; display:flex; gap:8px; }
  button { font:inherit; font-size:12px; padding:6px 10px; border-radius:8px; border:1px solid var(--border); background:#fff; cursor:pointer; }
  button.primary { background:var(--accent); color:#fff; border-color:var(--accent); }
  .footer { position:fixed; bottom:10px; left:14px; z-index:900; background:var(--surface); border:1px solid var(--border); border-radius:8px; padding:6px 10px; font-size:11px; color:var(--muted); }
</style>
</head>
<body>
<div id="map"></div>
<aside class="hud">
  <h1 id="title"></h1>
  <p id="subtitle"></p>
  <div class="meta" id="kpis"></div>
  <div class="actions">
    <button class="primary" id="dl-geojson">Export GeoJSON</button>
    <button id="toggle-wms">Toggle Bhuvan WMS</button>
  </div>
</aside>
<footer class="footer">Sources: Esri · © OpenStreetMap contributors · Open-Meteo (Copernicus DEM/CAMS) · NASA POWER · ISRO Bhuvan NRSC · DGM/IBM/GSI · No 7/12 or private records.</footer>
<script>
const DATA = ${embeddedProfile};
document.getElementById("title").textContent = DATA.place.short_name;
document.getElementById("subtitle").textContent = DATA.place.district + " District, " + DATA.place.division + " Division · " + DATA.place.lat + ", " + DATA.place.lon;

const map = L.map("map").setView([DATA.place.lat, DATA.place.lon], 13);
const street = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}", { attribution: "Esri" }).addTo(map);
const sat = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", { attribution: "Esri" });
const topo = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}", { attribution: "Esri" });
const osm = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "© OpenStreetMap" });
L.control.layers({ Street: street, Satellite: sat, Topo: topo, OSM: osm }, {}, { position: "topright" }).addTo(map);

const wms = L.tileLayer.wms("https://bhuvan-vec2.nrsc.gov.in/bhuvan/lulc/wms", {
  layers: "lulc:MH_LULC50K_1516", format: "image/png", transparent: true, opacity: 0.5, attribution: "ISRO Bhuvan NRSC"
}).addTo(map);

L.circle([DATA.place.lat, DATA.place.lon], { radius: DATA.radius_km * 1000, color: "#1d4ed8", weight: 1.5, dashArray: "5 5", fillOpacity: 0.04 }).addTo(map);
L.circleMarker([DATA.place.lat, DATA.place.lon], { radius: 8, color: "#fff", fillColor: "#1d4ed8", fillOpacity: 1, weight: 3 }).addTo(map)
  .bindPopup(DATA.place.short_name);

const colorMap = Object.fromEntries(DATA.layerMeta.map(m => [m.id, m.color]));
(DATA.markers || []).forEach(m => {
  const c = colorMap[m.layer] || "#1d4ed8";
  const marker = L.circleMarker([m.lat, m.lon], { radius: 6, color: c, fillColor: c, fillOpacity: 0.85, weight: 2 }).addTo(map);
  marker.bindPopup(document.createTextNode(m.name + " (" + m.layer + ")"));
});

const elev = DATA.terrain.value ? DATA.terrain.value.elevation_m + " m" : "N/A";
const aqi = DATA.layers.aqi.value ? DATA.layers.aqi.value.eaqi + " " + DATA.layers.aqi.value.status_label : "N/A";
const rain = DATA.layers.rainfall.value ? DATA.layers.rainfall.value.annual_mm + " mm" : "N/A";
const belt = DATA.layers.minerals.value ? DATA.layers.minerals.value.belt : "N/A";

const kpiEl = document.getElementById("kpis");
[["Elevation", elev], ["AQI (modeled)", aqi], ["Annual Rain", rain], ["Minerals", belt]].forEach(([k, v]) => {
  const div = document.createElement("div");
  div.className = "tile";
  const span = document.createElement("span");
  span.textContent = k;
  const b = document.createElement("b");
  b.textContent = v;
  div.appendChild(span);
  div.appendChild(b);
  kpiEl.appendChild(div);
});

let wmsOn = true;
document.getElementById("toggle-wms").addEventListener("click", () => {
  wmsOn = !wmsOn;
  wmsOn ? wms.addTo(map) : map.removeLayer(wms);
});
document.getElementById("dl-geojson").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(DATA.geoJson, null, 2)], { type: "application/geo+json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = DATA.place.district.toLowerCase().replace(/\\s+/g, "_") + "_geo_mcp.geojson";
  a.click();
  URL.revokeObjectURL(url);
});
</script>
</body>
</html>`;
}
