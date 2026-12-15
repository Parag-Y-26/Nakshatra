import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { AreaProfile } from '../types/geo';
import { buildProfileGeoJson, escapeHtml, safeEmbedJson } from './mapBuilder';
import { LAYER_META } from './presets';

let cachedLeafletAssets: { css: string; js: string } | null = null;

function resolveLeafletAssetPath(relPath: string): string {
  try {
    const req = createRequire(import.meta.url);
    return req.resolve(`leaflet/dist/${relPath}`);
  } catch {
    return path.resolve(process.cwd(), 'node_modules', 'leaflet', 'dist', relPath);
  }
}

function getInlineLeafletAssets(): { css: string; js: string } {
  if (cachedLeafletAssets) return cachedLeafletAssets;
  const cssRaw = fs.readFileSync(resolveLeafletAssetPath('leaflet.css'), 'utf8');
  const jsRaw = fs.readFileSync(resolveLeafletAssetPath('leaflet.js'), 'utf8');
  // Prevent premature tag termination if any string literal inside vendor assets matches closing tags.
  const css = cssRaw.replace(/<\/style/gi, '<\\/style');
  const js = jsRaw.replace(/<\/script/gi, '<\\/script');
  cachedLeafletAssets = { css, js };
  return cachedLeafletAssets;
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
  const leaflet = getInlineLeafletAssets();

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${title}</title>
<style>${leaflet.css}</style>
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
<script>${leaflet.js}</script>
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
