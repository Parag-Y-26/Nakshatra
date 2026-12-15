import { ChevronDown, Crosshair, ExternalLink, MapPin, RefreshCw, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type {
  AreaProfile,
  FeaturePin,
  LayerId,
  LayerResult,
  WmsOverlayCapability,
} from '../types/geo';
import { LAYER_OVERLAY_SPECS } from '../mcp/layerApis';
import { LAYER_META } from '../mcp/presets';
import { RainfallChart } from './RainfallChart';

interface InsightsSheetProps {
  profile: AreaProfile;
  enabledLayers: Record<LayerId, boolean>;
  focusedLayer: LayerId | null;
  wmsCapabilities?: Record<string, WmsOverlayCapability>;
  isLoading: boolean;
  loadingLayerId: LayerId | null;
  onRefreshLive: () => void;
  onFetchLayerLive: (id: LayerId) => void;
  onSoloLayer: (id: LayerId) => void;
  onShowAllLayers: () => void;
  onFocusFeature: (feature: FeaturePin) => void;
  onClose: () => void;
}

function getEndpointHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function MetricBar({
  label,
  value,
  unit,
  max,
  color,
}: {
  label: string;
  value: number | null;
  unit: string;
  max: number;
  color: string;
}) {
  const pct = value !== null ? Math.min(100, Math.max(4, Math.round((value / max) * 100))) : 0;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-[#434954]">{label}</span>
        <span className="font-mono-tabular font-medium text-[#141619]">
          {value !== null ? `${value} ${unit}` : 'N/A'}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#eaeae5]">
        <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: color }} />
      </div>
    </div>
  );
}

function LayerStructuredBody({
  id,
  profile,
  wmsCapabilities,
  onFocusFeature,
}: {
  id: LayerId;
  profile: AreaProfile;
  wmsCapabilities?: Record<string, WmsOverlayCapability>;
  onFocusFeature: (feature: FeaturePin) => void;
}) {
  switch (id) {
    case 'aqi': {
      const v = profile.layers.aqi.value;
      if (!v) return <p>{profile.layers.aqi.summary}</p>;
      return (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-x-4 gap-y-2">
            <MetricBar label="PM2.5" value={v.pm2_5} unit="µg/m³" max={100} color="#dc2626" />
            <MetricBar label="PM10" value={v.pm10} unit="µg/m³" max={150} color="#ea580c" />
            <MetricBar label="NO₂" value={v.no2} unit="µg/m³" max={80} color="#d97706" />
            <MetricBar label="O₃" value={v.o3} unit="µg/m³" max={240} color="#2563eb" />
          </div>
          <p className="text-[12px] text-[#434954]">
            EAQI <strong className="font-mono-tabular text-[#141619]">{v.eaqi ?? 'N/A'}</strong> (
            {v.status_label}) · {v.cpcb_station_note}
          </p>
        </div>
      );
    }

    case 'wind': {
      const v = profile.layers.wind.value;
      if (!v) return <p>{profile.layers.wind.summary}</p>;
      const climKmh =
        v.climatology_ann_kmh ??
        (v.climatology_ann_ms !== null
          ? Math.round(v.climatology_ann_ms * 3.6 * 10) / 10
          : null);
      return (
        <div className="tabular grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded-[8px] bg-[#f2f2ee] px-2.5 py-1.5">
            <div className="text-[10.5px] text-[#6c7380]">10m Speed</div>
            <div className="text-[12.5px] font-semibold text-[#141619]">
              {v.speed_10m_kmh ?? 'N/A'} km/h
            </div>
          </div>
          <div className="rounded-[8px] bg-[#f2f2ee] px-2.5 py-1.5">
            <div className="text-[10.5px] text-[#6c7380]">Gusts</div>
            <div className="text-[12.5px] font-semibold text-[#141619]">
              {v.gusts_10m_kmh ?? 'N/A'} km/h
            </div>
          </div>
          <div className="rounded-[8px] bg-[#f2f2ee] px-2.5 py-1.5">
            <div className="text-[10.5px] text-[#6c7380]">80m Hub</div>
            <div className="text-[12.5px] font-semibold text-[#141619]">
              {v.speed_80m_kmh ?? 'N/A'} km/h
            </div>
          </div>
          <div className="rounded-[8px] bg-[#f2f2ee] px-2.5 py-1.5">
            <div className="text-[10.5px] text-[#6c7380]">30-yr Mean</div>
            <div className="text-[12.5px] font-semibold text-[#141619]">
              {climKmh !== null ? `${climKmh} km/h` : 'N/A'} · {v.direction_deg ?? '—'}°
            </div>
          </div>
        </div>
      );
    }

    case 'rainfall': {
      const v = profile.layers.rainfall.value;
      if (!v) return <p>{profile.layers.rainfall.summary}</p>;
      return (
        <p className="text-[12.5px] leading-[1.5] text-[#434954]">
          Annual normal (IMD 1971–2020 50-yr LPA / NASA POWER){' '}
          <strong className="font-mono-tabular text-[#141619]">{v.annual_mm} mm</strong>, with{' '}
          <strong className="font-mono-tabular text-[#141619]">
            {v.monsoon_mm} mm ({v.monsoon_pct}%)
          </strong>{' '}
          falling in Jun–Sep monsoon. Mean annual surface temperature:{' '}
          <strong className="font-mono-tabular text-[#141619]">{v.mean_temp_c ?? 'N/A'}°C</strong>.
        </p>
      );
    }

    case 'groundwater': {
      const v = profile.layers.groundwater.value;
      if (!v) return <p>{profile.layers.groundwater.summary}</p>;
      return (
        <div className="text-[12.5px] leading-[1.5] text-[#434954]">
          <div className="flex flex-wrap items-center gap-2">
            <strong className="text-[#141619]">{v.aquifer}</strong>
            {!v.telemetry_available && (
              <span className="inline-flex items-center rounded-[5px] border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-amber-900">
                No live telemetry
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[12px]">Agency: {v.agency}.</p>
          <p className="mt-1 text-[12px]">
            {v.nearest_station
              ? `Nearest station ${v.nearest_station} (${v.distance_km} km): ${v.water_level_mbgl} mbgl.`
              : 'No live groundwater telemetry client is implemented; showing cited GSDA / CGWB regional aquifer classification without fabricating depth.'}
          </p>
        </div>
      );
    }

    case 'minerals': {
      const v = profile.layers.minerals.value;
      if (!v) return <p>{profile.layers.minerals.summary}</p>;
      return (
        <div className="flex flex-col gap-1.5 text-[12px] leading-[1.5] text-[#434954]">
          <p>
            <strong className="text-[#141619]">{v.belt}</strong> ({v.district} District, {v.division}{' '}
            Division)
          </p>
          <p>
            <span className="font-medium text-[#141619]">Minerals:</span> {v.minerals.join(', ')}
          </p>
          <p>
            <span className="font-medium text-[#141619]">Key belts:</span>{' '}
            {v.major_deposits.join(', ')}
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-[11px]">
            {v.citations.map((cit) => (
              <a
                key={cit.authority}
                href={cit.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[#1d4ed8] hover:underline"
              >
                <span>{cit.authority.split('(')[0].trim()}</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            ))}
          </div>
        </div>
      );
    }

    case 'infra': {
      const v = profile.layers.infra.value;
      if (!v) return <p>{profile.layers.infra.summary}</p>;
      return (
        <div className="flex flex-col gap-2 text-[12px] text-[#434954]">
          <div className="tabular flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px]">
            <span>Highways: {v.counts.highways}</span>
            <span>· Rail: {v.counts.railways}</span>
            <span>· Hospitals: {v.counts.hospitals}</span>
            <span>· Substations: {v.counts.substations}</span>
            <span>· Industrial: {v.counts.industrial}</span>
            {v.truncated && (
              <span className="rounded-[5px] border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                Truncated
              </span>
            )}
          </div>
          {v.features.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {v.features.map((f) => (
                <button
                  key={f.osm_id ?? `${f.name}-${f.lat}-${f.lon}`}
                  type="button"
                  onClick={() => onFocusFeature(f)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-[8px] border border-[rgba(20,22,25,0.12)] bg-[#f2f2ee] px-2 py-1 text-[11.5px] font-medium text-[#141619] hover:border-[#4f46e5] hover:bg-white"
                >
                  <MapPin className="h-3 w-3 text-[#4f46e5]" />
                  <span>{f.name}</span>
                </button>
              ))}
            </div>
          )}
          <p className="text-[11px] text-[#6c7380]">{v.ownership_disclaimer}</p>
        </div>
      );
    }

    case 'forest': {
      const v = profile.layers.forest.value;
      if (!v) return <p>{profile.layers.forest.summary}</p>;
      const bhuvanUnavailable = wmsCapabilities?.bhuvan_lulc_1516?.available === false;
      return (
        <div className="flex flex-col gap-2 text-[12px] text-[#434954]">
          <div className="flex flex-wrap items-center gap-2">
            <p>
              {v.summary} ({v.protected_count} protected, {v.wooded_count} wooded/park polygons · WMS{' '}
              <code className="font-mono-tabular text-[11px] text-[#141619]">{v.bhuvan_layer}</code>).
            </p>
            {v.truncated && (
              <span className="rounded-[5px] border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                Truncated
              </span>
            )}
          </div>
          {v.features.length === 0 && (
            <p className="rounded-[8px] border border-[rgba(20,22,25,0.10)] bg-[#f8f8f5] px-2.5 py-1.5 text-[11.5px] text-[#434954]">
              {bhuvanUnavailable
                ? `No forest data: 0 OSM forest polygons within ${profile.radius_km} km and ISRO Bhuvan LULC WMS is currently unavailable.`
                : `No OSM forest/park polygons mapped within ${profile.radius_km} km. Enable ISRO Bhuvan LULC WMS in Layers for 1:50K canopy tiles.`}
            </p>
          )}
          {v.features.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {v.features.map((f) => (
                <button
                  key={f.osm_id ?? `${f.name}-${f.lat}-${f.lon}`}
                  type="button"
                  onClick={() => onFocusFeature(f)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-[8px] border border-[rgba(20,22,25,0.12)] bg-[#f2f2ee] px-2 py-1 text-[11.5px] font-medium text-[#141619] hover:border-[#15803d] hover:bg-white"
                >
                  <MapPin className="h-3 w-3 text-[#15803d]" />
                  <span>{f.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      );
    }

    case 'soil': {
      const v = profile.layers.soil.value;
      if (!v) return <p>{profile.layers.soil.summary}</p>;
      const hasTex = v.clay_pct !== null && v.sand_pct !== null && v.silt_pct !== null;
      return (
        <div className="flex flex-col gap-2 text-[12px] text-[#434954]">
          <p className="font-medium text-[#141619]">{v.inferred_class}</p>
          {hasTex && (
            <div>
              <div className="flex h-2 w-full overflow-hidden rounded-full bg-[#eaeae5]">
                <div
                  style={{ width: `${v.clay_pct}%`, backgroundColor: '#854d0e' }}
                  title={`Clay ${v.clay_pct}%`}
                />
                <div
                  style={{ width: `${v.sand_pct}%`, backgroundColor: '#d97706' }}
                  title={`Sand ${v.sand_pct}%`}
                />
                <div
                  style={{ width: `${v.silt_pct}%`, backgroundColor: '#a8a29e' }}
                  title={`Silt ${v.silt_pct}%`}
                />
              </div>
              <div className="font-mono-tabular mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-[11px] text-[#434954]">
                <span>Clay {v.clay_pct}%</span>
                <span>Sand {v.sand_pct}%</span>
                <span>Silt {v.silt_pct}%</span>
                <span>pH {v.ph ?? 'N/A'}</span>
                <span>SOC {v.soc_g_kg !== null ? `${v.soc_g_kg} g/kg` : 'N/A'}</span>
              </div>
            </div>
          )}
          <p className="font-mono-tabular text-[11.5px]">
            {!hasTex && v.soc_g_kg !== null ? `SOC: ${v.soc_g_kg} g/kg · ` : ''}
            Moisture (0–1 cm): {v.moisture_m3_m3 ?? 'N/A'} m³/m³ · Temp (0 cm): {v.temp_0cm_c ?? 'N/A'}°C ·
            Tier: {v.data_tier}
          </p>
        </div>
      );
    }

    case 'surface_water': {
      const v = profile.layers.surface_water.value;
      if (!v) return <p>{profile.layers.surface_water.summary}</p>;
      return (
        <div className="flex flex-col gap-2 text-[12px] text-[#434954]">
          <div className="flex flex-wrap items-center gap-2">
            <p>
              <strong className="text-[#141619]">{v.basin_note}</strong> · Rivers/streams:{' '}
              {v.counts.rivers_streams}, Dams/reservoirs: {v.counts.dams_reservoirs}, Lakes:{' '}
              {v.counts.lakes_wetlands}, Canals: {v.counts.canals}.
            </p>
            {v.truncated && (
              <span className="rounded-[5px] border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                Truncated
              </span>
            )}
          </div>
          {v.features.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {v.features.map((f) => (
                <button
                  key={f.osm_id ?? `${f.name}-${f.lat}-${f.lon}`}
                  type="button"
                  onClick={() => onFocusFeature(f)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-[8px] border border-[rgba(20,22,25,0.12)] bg-[#f2f2ee] px-2 py-1 text-[11.5px] font-medium text-[#141619] hover:border-[#0369a1] hover:bg-white"
                >
                  <MapPin className="h-3 w-3 text-[#0369a1]" />
                  <span>{f.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      );
    }

    case 'crops': {
      const v = profile.layers.crops.value;
      if (!v) return <p>{profile.layers.crops.summary}</p>;
      return (
        <div className="flex flex-col gap-2 text-[12px] text-[#434954]">
          <div className="flex flex-col gap-1">
            <p>
              <span className="font-medium text-[#141619]">Agro-climatic zone:</span>{' '}
              {v.agro_climatic_zone}
            </p>
            <p>
              <span className="font-medium text-[#141619]">Kharif (inferred):</span>{' '}
              {v.kharif_suitable.join(', ')}
            </p>
            <p>
              <span className="font-medium text-[#141619]">Rabi (inferred):</span>{' '}
              {v.rabi_suitable.join(', ')}
            </p>
            <p className="text-[11.5px] text-[#6c7380]">{v.season_summary}</p>
          </div>
          {v.mandi_records.length > 0 && (
            <div className="overflow-x-auto rounded-[8px] border border-[rgba(20,22,25,0.10)] bg-[#fafaf8]">
              <table className="w-full border-collapse text-left text-[11px]">
                <thead>
                  <tr className="border-b border-[rgba(20,22,25,0.08)] bg-[#f2f2ee] text-[#434954]">
                    <th className="px-2 py-1.5 font-semibold">Commodity</th>
                    <th className="px-2 py-1.5 font-semibold">Market</th>
                    <th className="px-2 py-1.5 text-right font-semibold">Min / Max / Modal (₹/qtl)</th>
                    <th className="px-2 py-1.5 text-right font-semibold">Date</th>
                  </tr>
                </thead>
                <tbody className="font-mono-tabular divide-y divide-[rgba(20,22,25,0.06)]">
                  {v.mandi_records.map((rec, i) => {
                    const rangeParts = [
                      rec.min_price_inr_qtl ?? '—',
                      rec.max_price_inr_qtl ?? '—',
                      rec.modal_price_inr_qtl,
                    ];
                    return (
                      <tr key={`${rec.commodity}-${rec.market}-${i}`}>
                        <td className="px-2 py-1 font-sans font-medium text-[#141619]">
                          {rec.commodity}
                        </td>
                        <td className="px-2 py-1 font-sans text-[#434954]">{rec.market}</td>
                        <td className="px-2 py-1 text-right text-[#141619]">
                          {rangeParts[0]} / {rangeParts[1]} /{' '}
                          <strong>{rangeParts[2]}</strong>
                        </td>
                        <td className="px-2 py-1 text-right text-[#6c7380]">{rec.arrival_date}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      );
    }
  }
}

export function InsightsSheet({
  profile,
  enabledLayers,
  focusedLayer,
  wmsCapabilities,
  isLoading,
  loadingLayerId,
  onRefreshLive,
  onFetchLayerLive,
  onSoloLayer,
  onShowAllLayers,
  onFocusFeature,
  onClose,
}: InsightsSheetProps) {
  const terrain = profile.terrain.value;
  const aqi = profile.layers.aqi.value;
  const wind = profile.layers.wind.value;
  const rain = profile.layers.rainfall.value;

  const kpis = [
    {
      k: 'Elevation',
      v: terrain ? `${terrain.elevation_m} m` : 'N/A',
      s: terrain ? `Slope ${terrain.slope_deg}° ${terrain.aspect_cardinal}` : 'DEM unavailable',
    },
    {
      k: 'Live AQI',
      v: aqi?.eaqi !== null && aqi?.eaqi !== undefined ? `${aqi.eaqi}` : 'N/A',
      s: aqi ? `PM2.5 ${aqi.pm2_5 ?? 'N/A'} µg/m³` : 'Unavailable',
    },
    {
      k: 'Wind',
      v:
        wind?.speed_10m_kmh !== null && wind?.speed_10m_kmh !== undefined
          ? `${wind.speed_10m_kmh} km/h`
          : 'N/A',
      s: wind ? `80m: ${wind.speed_80m_kmh ?? 'N/A'} km/h` : 'Unavailable',
    },
    {
      k: 'Rainfall',
      v: rain ? `${rain.annual_mm} mm` : 'N/A',
      s: rain ? `${rain.monsoon_pct}% monsoon` : 'Unavailable',
    },
  ];

  const activeLayers = LAYER_META.filter((m) => enabledLayers[m.id]);

  // Preserve user-toggled accordion state across parent re-renders
  const [openLayerIds, setOpenLayerIds] = useState<Set<LayerId>>(() => {
    if (focusedLayer) return new Set([focusedLayer]);
    const first = activeLayers[0]?.id;
    return first ? new Set([first]) : new Set();
  });

  useEffect(() => {
    if (!focusedLayer) return;
    setOpenLayerIds((prev) => {
      if (prev.has(focusedLayer)) return prev;
      const next = new Set(prev);
      next.add(focusedLayer);
      return next;
    });
  }, [focusedLayer]);

  const handleToggleDetails = (id: LayerId, nextOpen: boolean) => {
    setOpenLayerIds((prev) => {
      const has = prev.has(id);
      if (has === nextOpen) return prev;
      const next = new Set(prev);
      if (nextOpen) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  return (
    <section
      id="sheet-insights"
      aria-label="Maharashtra area insights"
      className="flex max-h-[64vh] w-full flex-col overflow-hidden rounded-[18px] border border-[rgba(20,22,25,0.10)] bg-[rgba(255,255,255,0.96)] shadow-[0_14px_36px_rgba(20,22,25,0.14)] backdrop-blur-xl"
    >
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[rgba(20,22,25,0.10)] px-4 py-3.5">
        <div className="min-w-0">
          <div className="truncate text-[14px] font-semibold text-[#141619]">
            {profile.place.short_name}
          </div>
          <div className="font-mono-tabular text-[11px] text-[#6c7380]">
            {profile.place.district} · {profile.place.lat.toFixed(4)}, {profile.place.lon.toFixed(4)} · r={profile.radius_km} km
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onRefreshLive}
            disabled={isLoading}
            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[8px] border border-[rgba(20,22,25,0.18)] bg-white px-2.5 text-[12px] font-medium text-[#141619] hover:bg-[#f2f2ee] disabled:opacity-60"
          >
            <RefreshCw className={`h-3 w-3 ${isLoading ? 'animate-spin text-[#1d4ed8]' : ''}`} />
            <span>Refresh all live</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close insights sheet"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-[rgba(20,22,25,0.10)] bg-white text-[#141619] hover:bg-[#f2f2ee]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 pt-3.5 pb-4">
        {/* 4-column Tabular KPI Strip */}
        <div className="tabular mb-3.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {kpis.map((item) => (
            <div
              key={item.k}
              className="rounded-[12px] border border-[rgba(20,22,25,0.10)] bg-[#f2f2ee] p-2.5"
            >
              <div className="text-[11px] text-[#6c7380]">{item.k}</div>
              <div className="mt-0.5 text-[15px] font-semibold text-[#141619]">{item.v}</div>
              <div className="mt-0.5 text-[11px] text-[#434954]">{item.s}</div>
            </div>
          ))}
        </div>

        {/* 12-Month Monsoon Rainfall Chart */}
        {rain && (
          <div className="mb-3.5">
            <RainfallChart
              monthlyMm={rain.monthly_mm}
              monsoonPct={rain.monsoon_pct}
              annualMm={rain.annual_mm}
            />
          </div>
        )}

        {/* Filter status banner when subset/solo is active */}
        {activeLayers.length < LAYER_META.length && (
          <div className="mb-2 flex items-center justify-between text-[11.5px] text-[#6c7380]">
            <span>
              Showing {activeLayers.length} of {LAYER_META.length} active overlays
            </span>
            <button
              type="button"
              onClick={onShowAllLayers}
              className="cursor-pointer font-medium text-[#1d4ed8] hover:underline"
            >
              Show all 10 layers
            </button>
          </div>
        )}

        {/* 10 Rich Expandable Accordions with API Provenance & Overlay Actions */}
        {activeLayers.length === 0 ? (
          <p className="py-2 text-[12.5px] text-[#6c7380]">
            Enable layers in the Layers sheet to inspect provenance-cited details and map overlays.
          </p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {activeLayers.map((def) => {
              const res: LayerResult<unknown> = profile.layers[def.id];
              const spec = LAYER_OVERLAY_SPECS[def.id];
              const isSolo = focusedLayer === def.id;
              const isFetching = loadingLayerId === def.id;
              const isOpen = openLayerIds.has(def.id);

              return (
                <details
                  key={def.id}
                  open={isOpen}
                  onToggle={(e) => handleToggleDetails(def.id, e.currentTarget.open)}
                  className={`group overflow-hidden rounded-[12px] border bg-white ${
                    isSolo ? 'border-[#1d4ed8]' : 'border-[rgba(20,22,25,0.10)]'
                  }`}
                >
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-[13px] font-medium text-[#141619]">
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-[3px]"
                        style={{ backgroundColor: def.color }}
                      />
                      <span className="truncate">{def.label}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2 text-[11.5px] font-normal text-[#6c7380]">
                      <span className="hidden max-w-[200px] truncate sm:inline">
                        {res.provenance.source}
                      </span>
                      <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" />
                    </span>
                  </summary>

                  <div className="border-t border-[rgba(20,22,25,0.06)] px-3 pt-2.5 pb-3 pl-[30px]">
                    <LayerStructuredBody
                      id={def.id}
                      profile={profile}
                      wmsCapabilities={wmsCapabilities}
                      onFocusFeature={onFocusFeature}
                    />

                    {/* API Used & Provenance Metadata (unboxed typographic line) */}
                    <div className="mt-2.5 border-t border-[rgba(20,22,25,0.06)] pt-2 text-[11px] text-[#6c7380]">
                      <div>
                        <span className="font-medium text-[#434954]">API:</span>{' '}
                        <span>{res.provenance.source}</span>
                        <span aria-hidden="true"> · </span>
                        <code className="font-mono-tabular text-[#434954]">
                          {getEndpointHost(res.provenance.url)}
                        </code>
                        <span aria-hidden="true"> · </span>
                        <code className="font-mono-tabular text-[#434954]">{spec.mcpTool}</code>
                      </div>
                      <div className="mt-0.5">
                        <span>kind: {res.provenance.kind}</span>
                        <span aria-hidden="true"> · </span>
                        <span>status: {res.status}</span>
                        <span aria-hidden="true"> · </span>
                        <span>confidence: {res.provenance.confidence}</span>
                        <span aria-hidden="true"> · </span>
                        <span>overlay: {spec.overlayType}</span>
                      </div>
                    </div>

                    {res.warnings.length > 0 && (
                      <p className="mt-1.5 text-[11.5px] text-[#854d0e]">
                        Note: {res.warnings.join(' ')}
                      </p>
                    )}

                    {/* Per-layer Live Fetch & Solo Overlay Actions */}
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onSoloLayer(def.id)}
                        className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] px-2.5 text-[11.5px] font-medium transition-colors ${
                          isSolo
                            ? 'bg-[#1d4ed8] text-white'
                            : 'border border-[rgba(20,22,25,0.16)] bg-white text-[#141619] hover:bg-[#f2f2ee]'
                        }`}
                      >
                        <Crosshair className="h-3 w-3" />
                        <span>{isSolo ? 'Showing solo overlay' : 'Solo on map'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onFetchLayerLive(def.id)}
                        disabled={isFetching}
                        className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] border border-[rgba(20,22,25,0.16)] bg-white px-2.5 text-[11.5px] font-medium text-[#141619] hover:bg-[#f2f2ee] disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${isFetching ? 'animate-spin text-[#1d4ed8]' : ''}`}
                        />
                        <span>{isFetching ? 'Fetching API...' : `Fetch live ${spec.mcpTool}`}</span>
                      </button>
                    </div>
                  </div>
                </details>
              );
            })}
          </div>
        )}

        <p className="mt-3 text-[11px] text-[#6c7380]">{profile.privacy_notice}</p>
      </div>
    </section>
  );
}
