import { Crosshair, RefreshCw, Trash2, Upload, X } from 'lucide-react';
import { useRef } from 'react';
import type {
  AreaProfile,
  GeoJsonInspection,
  LayerId,
  WmsOverlayCapability,
} from '../types/geo';
import {
  EXTRA_OVERLAYS,
  LAYER_OVERLAY_SPECS,
  type ExtraOverlayId,
} from '../mcp/layerApis';
import { LAYER_META } from '../mcp/presets';
import type { BaseMapId } from './MapCanvas';

interface LayersSheetProps {
  profile: AreaProfile;
  baseMap: BaseMapId;
  activeExtraOverlays: Record<ExtraOverlayId, boolean>;
  wmsCapabilities: Record<string, WmsOverlayCapability>;
  overlayOpacity: number;
  enabledLayers: Record<LayerId, boolean>;
  focusedLayer: LayerId | null;
  selectedApiByLayer: Record<LayerId, string>;
  loadingLayerId: LayerId | null;
  showStencil: boolean;
  customGeoInfo: GeoJsonInspection | null;
  onChangeBaseMap: (id: BaseMapId) => void;
  onToggleExtraOverlay: (id: ExtraOverlayId, enabled: boolean) => void;
  onChangeOverlayOpacity: (opacity: number) => void;
  onToggleLayer: (id: LayerId, checked: boolean) => void;
  onSoloLayer: (id: LayerId) => void;
  onChangeLayerApi: (id: LayerId, apiId: string) => void;
  onFetchLayerLive: (id: LayerId) => void;
  onToggleAllLayers: () => void;
  onToggleStencil: (checked: boolean) => void;
  onUploadGeoJson: (file: File) => void;
  onClearGeoJson: () => void;
  onClose: () => void;
}

const BASE_OPTIONS: Array<{ id: BaseMapId; label: string }> = [
  { id: 'street', label: 'Roadmap' },
  { id: 'satellite', label: 'Satellite' },
  { id: 'topo', label: 'Terrain' },
  { id: 'gray', label: 'Hybrid' },
];

export function LayersSheet({
  profile,
  baseMap,
  activeExtraOverlays,
  wmsCapabilities,
  overlayOpacity,
  enabledLayers,
  focusedLayer,
  selectedApiByLayer,
  loadingLayerId,
  showStencil,
  customGeoInfo,
  onChangeBaseMap,
  onToggleExtraOverlay,
  onChangeOverlayOpacity,
  onToggleLayer,
  onSoloLayer,
  onChangeLayerApi,
  onFetchLayerLive,
  onToggleAllLayers,
  onToggleStencil,
  onUploadGeoJson,
  onClearGeoJson,
  onClose,
}: LayersSheetProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const enabledCount = LAYER_META.filter((m) => enabledLayers[m.id]).length;

  return (
    <section
      id="sheet-layers"
      aria-label="Map layers and overlays"
      className="flex max-h-[64vh] w-full flex-col overflow-hidden rounded-[18px] border border-[rgba(20,22,25,0.10)] bg-[rgba(255,255,255,0.96)] shadow-[0_14px_36px_rgba(20,22,25,0.14)] backdrop-blur-xl"
    >
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[rgba(20,22,25,0.10)] px-4 py-3.5">
        <div className="min-w-0">
          <div className="text-[14px] font-semibold text-[#141619]">
            Layers, Overlays &amp; APIs
          </div>
          <div className="text-[11px] text-[#6c7380]">
            {enabledCount}/10 thematic overlays displayed
            {focusedLayer ? ` · solo: ${LAYER_OVERLAY_SPECS[focusedLayer].label}` : ''}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleAllLayers}
            className="h-7 cursor-pointer rounded-[8px] border border-[rgba(20,22,25,0.18)] bg-white px-2.5 text-[12px] font-medium text-[#141619] transition-opacity hover:opacity-85"
          >
            {enabledCount < LAYER_META.length ? 'Show all' : 'Hide all'}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close layers sheet"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-[rgba(20,22,25,0.10)] bg-white text-[#141619] hover:bg-[#f2f2ee]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 pt-3.5 pb-4">
        {/* 4-column Segmented Base Map Switcher */}
        <div
          role="group"
          aria-label="Base map style"
          className="mb-3.5 grid grid-cols-4 gap-1 rounded-[12px] bg-[#f2f2ee] p-1"
        >
          {BASE_OPTIONS.map((opt) => {
            const active = baseMap === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeBaseMap(opt.id)}
                className={`h-[30px] cursor-pointer rounded-[8px] text-[12px] font-medium transition-colors ${
                  active
                    ? 'bg-white text-[#141619] shadow-[0_2px_8px_rgba(20,22,25,0.08)]'
                    : 'text-[#434954] hover:text-[#141619]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Official Government WMS & Terrain Overlays */}
        <div className="mb-3.5 rounded-[12px] border border-[rgba(20,22,25,0.08)] bg-[#f2f2ee] p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[12px] font-semibold text-[#141619]">
              Official Map Overlays (WMS &amp; Relief)
            </span>
            <div className="tabular flex items-center gap-2 text-[11.5px] text-[#434954]">
              <span>Opacity</span>
              <input
                type="range"
                min="0.1"
                max="0.95"
                step="0.05"
                value={overlayOpacity}
                onChange={(e) => onChangeOverlayOpacity(parseFloat(e.target.value))}
                aria-label="WMS overlay opacity"
                className="w-[74px] accent-[#1d4ed8]"
              />
              <span className="w-8 text-right font-medium">
                {Math.round(overlayOpacity * 100)}%
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {EXTRA_OVERLAYS.map((ov) => {
              const cap = ov.protocol === 'OGC WMS' ? wmsCapabilities[ov.id] : undefined;
              const isUnavailable = Boolean(cap && !cap.available);
              return (
                <label
                  key={ov.id}
                  data-testid={`extra-overlay-${ov.id}`}
                  className={`flex items-center justify-between gap-2 rounded-[8px] bg-white px-2.5 py-1.5 ${
                    isUnavailable ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'
                  }`}
                >
                  <span className="min-w-0">
                    <span className="block truncate text-[11.5px] font-medium text-[#141619]">
                      {ov.label}
                    </span>
                    <span className="block truncate text-[10px] text-[#6c7380]">
                      {ov.agency} · {ov.protocol}
                      {cap?.available && cap.srs ? ` (${cap.srs})` : ''}
                    </span>
                    {isUnavailable && (
                      <span
                        data-testid={`wms-unavailable-${ov.id}`}
                        className="mt-0.5 block truncate text-[10px] font-medium text-[#b91c1c]"
                        title={cap?.error ?? 'WMS GetCapabilities check failed'}
                      >
                        Unavailable: {cap?.error ?? 'WMS layer unreachable'}
                      </span>
                    )}
                  </span>
                  <span className="apple-switch shrink-0">
                    <input
                      type="checkbox"
                      disabled={isUnavailable}
                      checked={!isUnavailable && Boolean(activeExtraOverlays[ov.id])}
                      onChange={(e) => onToggleExtraOverlay(ov.id, e.target.checked)}
                    />
                    <span className="apple-slider" />
                  </span>
                </label>
              );
            })}
          </div>
        </div>

        {/* 10 Maharashtra Layer Cards with Active API & Solo Overlay Controls */}
        <div className="mb-2 flex items-center justify-between text-[12px]">
          <span className="font-semibold text-[#141619]">10 Maharashtra Sector Overlays</span>
          <span className="text-[11px] text-[#6c7380]">Toggle, solo, or switch API source</span>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {LAYER_META.map((def) => {
            const spec = LAYER_OVERLAY_SPECS[def.id];
            const layerRes = profile.layers[def.id];
            const isSolo = focusedLayer === def.id;
            const isFetching = loadingLayerId === def.id;
            const selectedApiId = selectedApiByLayer[def.id] ?? spec.defaultApiId;
            const activeApi =
              spec.apiOptions.find((o) => o.id === selectedApiId) ?? spec.apiOptions[0];

            return (
              <div
                key={def.id}
                className={`flex flex-col justify-between gap-2 rounded-[12px] border px-2.5 py-2 transition-colors ${
                  isSolo
                    ? 'border-[#1d4ed8] bg-[#f8faff]'
                    : 'border-[rgba(20,22,25,0.10)] bg-white'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-[3px]"
                      style={{ backgroundColor: def.color }}
                    />
                    <span className="truncate text-[12.5px] font-semibold text-[#141619]">
                      {def.label}
                    </span>
                  </label>
                  <label className="apple-switch" aria-label={`Toggle ${def.label} overlay`}>
                    <input
                      type="checkbox"
                      checked={enabledLayers[def.id]}
                      onChange={(e) => onToggleLayer(def.id, e.target.checked)}
                    />
                    <span className="apple-slider" />
                  </label>
                </div>

                <div className="text-[11px] leading-[1.35] text-[#6c7380]">
                  <div className="truncate font-medium text-[#434954]">{activeApi.label}</div>
                  <div className="truncate">{spec.overlayType}</div>
                </div>

                {spec.apiOptions.length > 1 && (
                  <select
                    aria-label={`API source for ${def.label}`}
                    value={selectedApiId}
                    onChange={(e) => onChangeLayerApi(def.id, e.target.value)}
                    className="h-7 w-full rounded-[6px] border border-[rgba(20,22,25,0.14)] bg-[#f2f2ee] px-2 text-[11px] text-[#141619]"
                  >
                    {spec.apiOptions.map((opt) => (
                      <option
                        key={opt.id}
                        value={opt.id}
                        disabled={opt.status === 'unimplemented'}
                      >
                        {opt.status === 'unimplemented'
                          ? `${opt.label} (unimplemented)`
                          : opt.label}
                      </option>
                    ))}
                  </select>
                )}

                <div className="flex items-center justify-between gap-1.5 border-t border-[rgba(20,22,25,0.06)] pt-1.5 text-[11px]">
                  <span className="truncate text-[#6c7380]">
                    {layerRes.provenance.kind} · {layerRes.status}
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onSoloLayer(def.id)}
                      aria-label={`Solo ${def.label} overlay on map`}
                      className={`inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] px-1.5 text-[11px] font-medium transition-colors ${
                        isSolo
                          ? 'bg-[#1d4ed8] text-white'
                          : 'bg-[#f2f2ee] text-[#434954] hover:text-[#141619]'
                      }`}
                    >
                      <Crosshair className="h-3 w-3" />
                      <span>{isSolo ? 'Soloed' : 'Solo'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onFetchLayerLive(def.id)}
                      disabled={isFetching}
                      aria-label={`Fetch live API for ${def.label}`}
                      className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] bg-[#f2f2ee] text-[#434954] hover:text-[#141619] disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${isFetching ? 'animate-spin text-[#1d4ed8]' : ''}`}
                      />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Terrain 5-point stencil & Local GSI Bhukosh GeoJSON Drop-in */}
        <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-[rgba(20,22,25,0.08)] pt-3">
          <label className="flex cursor-pointer items-center gap-2 text-[12px] font-medium text-[#434954]">
            <span className="apple-switch">
              <input
                type="checkbox"
                checked={showStencil}
                onChange={(e) => onToggleStencil(e.target.checked)}
              />
              <span className="apple-slider" />
            </span>
            <span>5-point DEM stencil</span>
          </label>

          <div className="flex items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".geojson,.json,application/geo+json,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onUploadGeoJson(file);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[8px] border border-[rgba(20,22,25,0.18)] bg-white px-2.5 text-[12px] font-medium text-[#141619] hover:bg-[#f2f2ee]"
            >
              <Upload className="h-3.5 w-3.5 text-[#434954]" />
              <span>Load GSI / NDAP GeoJSON</span>
            </button>
            {customGeoInfo && (
              <button
                type="button"
                onClick={onClearGeoJson}
                aria-label="Clear custom GeoJSON layer"
                className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-[8px] border border-[rgba(20,22,25,0.14)] bg-[#f2f2ee] px-2 text-[11.5px] text-[#434954] hover:text-[#141619]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{customGeoInfo.feature_count}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
