import { Compass, Crosshair, RotateCcw, X } from 'lucide-react';
import type { LayerId } from '../types/geo';
import { EXTRA_OVERLAYS, LAYER_OVERLAY_SPECS, type ExtraOverlayId } from '../mcp/layerApis';

interface MapLegendSheetProps {
  radiusKm: number;
  enabledLayers: Record<LayerId, boolean>;
  focusedLayer: LayerId | null;
  activeExtraOverlays: Record<ExtraOverlayId, boolean>;
  showStencil: boolean;
  onSoloLayer: (id: LayerId) => void;
  onShowAllLayers: () => void;
  onClose: () => void;
}

interface OverlayMarkingDoc {
  id: LayerId;
  shape: string;
  meaning: string;
  scale: string;
}

const OVERLAY_MARKING_DOCS: OverlayMarkingDoc[] = [
  {
    id: 'aqi',
    shape: 'EAQI heatmap + smooth iso-contours + drifting PM2.5 motes',
    meaning: 'Wind-advected regional air quality plume with glowing particulates & emitter/forest breathing halos',
    scale: 'Continuous + live haze',
  },
  {
    id: 'wind',
    shape: 'Aerodynamic ribbon streamlines + Beaufort wind barbs',
    meaning: 'Live flowing wind wakes with bright tip sparkles, speed-colored gust surges & feathered barbs',
    scale: 'Live viewport motion',
  },
  {
    id: 'rainfall',
    shape: 'Doppler radar sweep + slanted monsoon rain + isohyets',
    meaning: 'Rotating weather radar arc, wind-angled falling rain streaks, splash ripples & smooth isohyets',
    scale: 'Live Doppler radar',
  },
  {
    id: 'groundwater',
    shape: 'Teal piezometric contours + fractures + aquifer sonar',
    meaning: 'Continuous GSDA/CGWB potential contours, basalt fractures & pulsing subsurface recharge sonar waves',
    scale: 'Hydrogeological sonar',
  },
  {
    id: 'minerals',
    shape: 'Strike lithology strata + seismic scan + ore glints',
    meaning: 'NW–SE geological bands, GSI cross-hatch hachures, moving survey scanline & 4-point mineral glints',
    scale: 'Geological survey',
  },
  {
    id: 'soil',
    shape: 'Honeycomb pedological hex-grid + capillary moisture wave',
    meaning: 'Clay/laterite/vertisol hex cells with texture grain & living turquoise moisture waves across wet cells',
    scale: 'Hex-grid pedology',
  },
  {
    id: 'crops',
    shape: 'Contoured agro terraces + sunlit harvest breeze wave',
    meaning: 'Moisture-weighted Kharif/Rabi mosaic, curved furrow terraces & wind-driven golden shimmer bands',
    scale: 'Agro-climatic wave',
  },
  {
    id: 'forest',
    shape: 'Stippled tree-crown clusters + biosphere motes',
    meaning: 'Layered emerald canopy wash, tree-crown stippling, sanctuary breathing auras & rising forest motes',
    scale: 'Canopy biosphere',
  },
  {
    id: 'surface_water',
    shape: 'Bathymetric watershed channels + flowing droplets + ripples',
    meaning: 'Curved hydrological corridors with glowing downstream beads & multi-ring concentric dam/river ripples',
    scale: 'Live watershed flow',
  },
  {
    id: 'infra',
    shape: 'Blueprint arterial corridors + telemetry comet pulses',
    meaning: 'Range rings & double-stroked civic links with traveling transit pulses and pulsing hub radar pings',
    scale: 'Civic telemetry',
  },
];

const PIN_CODES: Array<{ code: string; label: string; color: string }> = [
  { code: 'HW', label: 'Highway / NH / SH', color: '#4f46e5' },
  { code: 'RL', label: 'Railway line / station', color: '#4f46e5' },
  { code: 'H+', label: 'Public hospital / clinic', color: '#4f46e5' },
  { code: 'PW', label: 'Power substation', color: '#4f46e5' },
  { code: 'IN', label: 'Industrial / MIDC zone', color: '#4f46e5' },
  { code: 'FR', label: 'Forest / woodland', color: '#15803d' },
  { code: 'PA', label: 'Protected area / sanctuary', color: '#15803d' },
  { code: 'RV', label: 'River / stream', color: '#0369a1' },
  { code: 'DM', label: 'Dam / reservoir', color: '#0369a1' },
  { code: 'LK', label: 'Lake / tank', color: '#0369a1' },
  { code: 'CN', label: 'Irrigation canal', color: '#0369a1' },
  { code: 'GW', label: 'Aquifer monitoring zone', color: '#0d9488' },
  { code: 'CR', label: 'Cropland / agro zone', color: '#65a30d' },
  { code: 'CL', label: 'Coal belt', color: '#b45309' },
  { code: 'BX', label: 'Bauxite deposit', color: '#b45309' },
  { code: 'FE', label: 'Iron / limestone belt', color: '#b45309' },
];

const BHUVAN_LULC_SWATCHES: Array<{ color: string; label: string; desc: string }> = [
  { color: '#f5ee6e', label: 'Agricultural / Cropland', desc: 'Kharif, Rabi & double-crop fields' },
  { color: '#e85dc5', label: 'Scrub / Barren / Fallow', desc: 'Deccan basalt scrubland & open rock' },
  { color: '#e54848', label: 'Built-up Settlements', desc: 'Urban towns, villages & highway corridors' },
  { color: '#4ba64b', label: 'Forest & Plantations', desc: 'Deciduous, evergreen & Sahyadri canopy' },
  { color: '#6fa8ff', label: 'Waterbodies', desc: 'Reservoirs, rivers, tanks & check dams' },
];

function MiniOverlayGlyph({ id }: { id: LayerId }) {
  switch (id) {
    case 'aqi':
      return (
        <svg viewBox="0 0 28 28" className="h-7 w-7 shrink-0" aria-hidden="true">
          <defs>
            <linearGradient id="g-aqi" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#22c55e" />
              <stop offset="50%" stopColor="#facc15" />
              <stop offset="100%" stopColor="#dc2626" />
            </linearGradient>
          </defs>
          <rect x="3" y="3" width="22" height="22" rx="6" fill="url(#g-aqi)" opacity="0.88" />
          <path d="M5 17 Q14 11 23 15" fill="none" stroke="#ffffff" strokeWidth="1.3" opacity="0.85" />
        </svg>
      );
    case 'wind':
      return (
        <svg viewBox="0 0 28 28" className="h-7 w-7 shrink-0" aria-hidden="true">
          <path d="M4 9 Q12 6 20 10" fill="none" stroke="#0284c7" strokeWidth="1.9" strokeLinecap="round" />
          <path d="M6 15 Q15 12 24 15" fill="none" stroke="#0d9488" strokeWidth="2.2" strokeLinecap="round" />
          <path d="M5 21 Q13 19 21 21" fill="none" stroke="#38bdf8" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case 'rainfall':
      return (
        <svg viewBox="0 0 28 28" className="h-7 w-7 shrink-0" aria-hidden="true">
          <defs>
            <linearGradient id="g-rain" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#93c5fd" />
              <stop offset="100%" stopColor="#1e40af" />
            </linearGradient>
          </defs>
          <rect x="3" y="3" width="22" height="22" rx="6" fill="url(#g-rain)" opacity="0.9" />
          <path d="M5 12 Q14 17 23 11" fill="none" stroke="#ffffff" strokeWidth="1.3" />
          <path d="M6 19 Q15 23 23 18" fill="none" stroke="#ffffff" strokeWidth="1.1" opacity="0.75" />
        </svg>
      );
    case 'groundwater':
      return (
        <svg viewBox="0 0 28 28" className="h-7 w-7 shrink-0" aria-hidden="true">
          <rect x="3" y="3" width="22" height="22" rx="6" fill="rgba(13,148,136,0.22)" stroke="#0d9488" strokeWidth="1.3" />
          <path d="M5 11 Q14 7 23 12" fill="none" stroke="#0f766e" strokeWidth="1.3" strokeDasharray="3 2" />
          <path d="M5 18 Q14 14 23 19" fill="none" stroke="#0f766e" strokeWidth="1.3" strokeDasharray="3 2" />
        </svg>
      );
    case 'minerals':
      return (
        <svg viewBox="0 0 28 28" className="h-7 w-7 shrink-0" aria-hidden="true">
          <rect x="3" y="3" width="22" height="22" rx="6" fill="rgba(217,119,6,0.25)" stroke="#b45309" strokeWidth="1.3" />
          <line x1="6" y1="22" x2="16" y2="6" stroke="#92400e" strokeWidth="1.3" />
          <line x1="12" y1="22" x2="22" y2="6" stroke="#92400e" strokeWidth="1.3" />
        </svg>
      );
    case 'soil':
      return (
        <svg viewBox="0 0 28 28" className="h-7 w-7 shrink-0" aria-hidden="true">
          <polygon points="10,5 15,8 15,13 10,16 5,13 5,8" fill="#854d0e" opacity="0.82" stroke="#fff" strokeWidth="1" />
          <polygon points="19,9 24,12 24,17 19,20 14,17 14,12" fill="#b45309" opacity="0.82" stroke="#fff" strokeWidth="1" />
          <polygon points="10,15 15,18 15,23 10,26 5,23 5,18" fill="#5c4033" opacity="0.82" stroke="#fff" strokeWidth="1" />
        </svg>
      );
    case 'crops':
      return (
        <svg viewBox="0 0 28 28" className="h-7 w-7 shrink-0" aria-hidden="true">
          <rect x="3" y="3" width="22" height="22" rx="6" fill="rgba(132,204,22,0.28)" stroke="#65a30d" strokeWidth="1.3" />
          <line x1="6" y1="10" x2="22" y2="12" stroke="#3f6212" strokeWidth="1.4" />
          <line x1="6" y1="16" x2="22" y2="18" stroke="#3f6212" strokeWidth="1.4" />
        </svg>
      );
    case 'forest':
      return (
        <svg viewBox="0 0 28 28" className="h-7 w-7 shrink-0" aria-hidden="true">
          <circle cx="11" cy="13" r="6" fill="rgba(21,128,61,0.45)" />
          <circle cx="18" cy="15" r="5.5" fill="rgba(21,128,61,0.65)" />
          <circle cx="14" cy="17" r="4.5" fill="#15803d" />
        </svg>
      );
    case 'surface_water':
      return (
        <svg viewBox="0 0 28 28" className="h-7 w-7 shrink-0" aria-hidden="true">
          <path d="M4 20 Q11 10 23 9" fill="none" stroke="#0369a1" strokeWidth="2" strokeDasharray="3 2" />
          <circle cx="19" cy="16" r="5.5" fill="rgba(56,189,248,0.28)" stroke="#0369a1" strokeWidth="1.3" />
          <circle cx="19" cy="16" r="2.2" fill="#0369a1" />
        </svg>
      );
    case 'infra':
      return (
        <svg viewBox="0 0 28 28" className="h-7 w-7 shrink-0" aria-hidden="true">
          <path d="M5 22 Q13 13 22 7" fill="none" stroke="#4f46e5" strokeWidth="2" strokeDasharray="3 2" />
          <rect x="15" y="4" width="9" height="9" rx="2.5" fill="#4f46e5" stroke="#fff" strokeWidth="1.2" />
          <circle cx="6" cy="21" r="2.8" fill="#1d4ed8" />
        </svg>
      );
  }
}

export function MapLegendSheet({
  radiusKm,
  enabledLayers,
  focusedLayer,
  activeExtraOverlays,
  showStencil,
  onSoloLayer,
  onShowAllLayers,
  onClose,
}: MapLegendSheetProps) {
  const activeExtraList = EXTRA_OVERLAYS.filter((o) => activeExtraOverlays[o.id]);

  return (
    <section
      id="map-legend-guide"
      role="dialog"
      aria-label="Map markings and overlay guide"
      className="pointer-events-auto absolute top-[68px] left-4 right-4 z-[920] flex max-h-[calc(100vh-150px)] flex-col overflow-hidden rounded-[18px] border border-[rgba(20,22,25,0.12)] bg-[rgba(255,255,255,0.96)] shadow-[0_16px_40px_rgba(20,22,25,0.16)] backdrop-blur-xl sm:right-auto sm:w-[460px] lg:max-h-[calc(100vh-215px)]"
    >
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[rgba(20,22,25,0.10)] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#1d4ed8] text-white">
            <Compass className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-[14px] font-semibold text-[#141619]">
              Map Markings &amp; Overlay Key
            </h2>
            <p className="truncate text-[11px] text-[#6c7380]">
              Click any overlay row to isolate it on the map
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {focusedLayer && (
            <button
              type="button"
              onClick={onShowAllLayers}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[8px] border border-[rgba(20,22,25,0.16)] bg-white px-2 text-[11.5px] font-medium text-[#1d4ed8] hover:bg-[#f2f2ee]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Show all</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close map markings guide"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-[rgba(20,22,25,0.10)] bg-white text-[#141619] hover:bg-[#f2f2ee]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 space-y-4 overflow-y-auto px-4 pt-3.5 pb-4">
        {/* 1. Core Location & DEM Terrain Markings */}
        <div>
          <div className="mb-2 text-[11.5px] font-semibold text-[#141619]">
            Target Pin &amp; DEM Terrain Markings
          </div>
          <div className="space-y-1.5 rounded-[12px] border border-[rgba(20,22,25,0.08)] bg-[#f2f2ee] p-2.5">
            <div className="flex items-center gap-2.5 rounded-[8px] bg-white px-2.5 py-2">
              <div className="flex h-7 w-7 shrink-0 items-center justify-center">
                <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#1d4ed8] ring-4 ring-[rgba(29,78,216,0.22)]">
                  <span className="h-1.5 w-1.5 rounded-full bg-white" />
                </span>
              </div>
              <div className="min-w-0">
                <div className="text-[12px] font-semibold text-[#141619]">
                  Selected Location &amp; Search Radius
                </div>
                <div className="text-[11px] text-[#434954]">
                  Blue center pin + dashed blue circle (<span className="font-mono-tabular">r={radiusKm} km</span>). Click anywhere on the map to re-pin.
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2.5 rounded-[8px] bg-white px-2.5 py-2">
              <svg viewBox="0 0 28 28" className="h-7 w-7 shrink-0" aria-hidden="true">
                <circle cx="14" cy="5" r="3" fill="#fff" stroke="#141619" strokeWidth="1.5" />
                <circle cx="14" cy="23" r="3" fill="#fff" stroke="#141619" strokeWidth="1.5" />
                <circle cx="5" cy="14" r="3" fill="#fff" stroke="#141619" strokeWidth="1.5" />
                <circle cx="23" cy="14" r="3" fill="#fff" stroke="#141619" strokeWidth="1.5" />
                <circle cx="14" cy="14" r="2.2" fill="#1d4ed8" />
              </svg>
              <div className="min-w-0">
                <div className="text-[12px] font-semibold text-[#141619]">
                  5-Point DEM Elevation Stencil{' '}
                  <span className="font-normal text-[#6c7380]">
                    · {showStencil ? 'visible' : 'hidden'}
                  </span>
                </div>
                <div className="text-[11px] text-[#434954]">
                  4 white N/S/E/W dots sampled from Copernicus 90 m DEM to compute terrain slope (&deg;) and aspect.
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 2. 10 Thematic Overlay Markings */}
        <div>
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11.5px] font-semibold text-[#141619]">
              10 Sector Overlay Markings
            </span>
            <span className="text-[10.5px] text-[#6c7380]">
              Callout badges show when ≤ 4 layers or soloed
            </span>
          </div>
          <div className="space-y-1.5">
            {OVERLAY_MARKING_DOCS.map((item) => {
              const spec = LAYER_OVERLAY_SPECS[item.id];
              const isEnabled = enabledLayers[item.id];
              const isSolo = focusedLayer === item.id;
              return (
                <div
                  key={item.id}
                  className={`flex items-start justify-between gap-2.5 rounded-[10px] border px-2.5 py-2 transition-colors ${
                    isSolo
                      ? 'border-[#1d4ed8] bg-[#e8efff]/45'
                      : isEnabled
                        ? 'border-[rgba(20,22,25,0.10)] bg-white'
                        : 'border-[rgba(20,22,25,0.06)] bg-[#f8f8f5] opacity-70'
                  }`}
                >
                  <div className="flex min-w-0 items-start gap-2.5">
                    <div className="mt-0.5">
                      <MiniOverlayGlyph id={item.id} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-1.5 text-[12px] font-semibold text-[#141619]">
                        <span>{spec.label}</span>
                        <span className="text-[10.5px] font-normal text-[#6c7380]">
                          · {item.scale}
                        </span>
                      </div>
                      <div className="text-[11px] font-medium text-[#434954]">{item.shape}</div>
                      <div className="text-[10.5px] leading-[1.35] text-[#6c7380]">
                        {item.meaning}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSoloLayer(item.id)}
                    title={isSolo ? 'Restore all overlays' : `Solo ${spec.label} overlay on map`}
                    className={`mt-0.5 inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[6px] border px-2 text-[10.5px] font-medium ${
                      isSolo
                        ? 'border-[#1d4ed8] bg-[#1d4ed8] text-white'
                        : 'border-[rgba(20,22,25,0.14)] bg-white text-[#141619] hover:bg-[#f2f2ee]'
                    }`}
                  >
                    <Crosshair className="h-2.5 w-2.5" />
                    <span>{isSolo ? 'Solo' : 'Focus'}</span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* 3. Square Category Pin Codes */}
        <div>
          <div className="mb-2 text-[11.5px] font-semibold text-[#141619]">
            Square Map Pin Codes (Click any pin for popup)
          </div>
          <div className="grid grid-cols-2 gap-1.5 rounded-[12px] border border-[rgba(20,22,25,0.08)] bg-[#f2f2ee] p-2.5">
            {PIN_CODES.map((pin) => (
              <div
                key={pin.code}
                className="flex items-center gap-2 rounded-[7px] bg-white px-2 py-1.5"
              >
                <span
                  className="font-mono-tabular flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] text-[9.5px] font-semibold text-white shadow-[0_1px_3px_rgba(20,22,25,0.2)]"
                  style={{ backgroundColor: pin.color }}
                >
                  {pin.code}
                </span>
                <span className="truncate text-[11px] text-[#141619]">{pin.label}</span>
              </div>
            ))}
          </div>
        </div>

        {/* 4. Official WMS & Raster Map Color Key */}
        <div>
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11.5px] font-semibold text-[#141619]">
              ISRO Bhuvan LULC &amp; Official WMS Colors
            </span>
            <span className="text-[10.5px] text-[#6c7380]">
              {activeExtraList.length > 0 ? `${activeExtraList.length} active` : 'none active'}
            </span>
          </div>
          <div className="space-y-1.5 rounded-[12px] border border-[rgba(20,22,25,0.08)] bg-[#f2f2ee] p-2.5">
            {BHUVAN_LULC_SWATCHES.map((s) => (
              <div key={s.label} className="flex items-center gap-2.5 rounded-[7px] bg-white px-2.5 py-1.5">
                <span
                  className="h-3.5 w-3.5 shrink-0 rounded-[4px] border border-[rgba(20,22,25,0.16)]"
                  style={{ backgroundColor: s.color }}
                />
                <span className="min-w-0 text-[11px] text-[#141619]">
                  <strong className="font-semibold">{s.label}</strong>{' '}
                  <span className="text-[#6c7380]">— {s.desc}</span>
                </span>
              </div>
            ))}
            <p className="pt-1 text-[10.5px] leading-[1.4] text-[#6c7380]">
              Optional overlays in <strong>Layers</strong> also add ISRO Bhuvan Geomorphology 1:50K (landforms), Wasteland 1:50K, and Esri Terrain Hillshade Relief (3D Sahyadri &amp; plateau shading).
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
