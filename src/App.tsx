import { BarChart3, Download, Layers, Mountain, RotateCcw, SquareDashed, Terminal, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AreaProfile,
  FeaturePin,
  GeoJsonInspection,
  LayerId,
  LayerResult,
  LiveSpatialGrid,
  MapMarker,
  PlaceCandidate,
  WmsCapabilitiesResponse,
  WmsOverlayCapability,
} from './types/geo';
import {
  EXTRA_OVERLAYS,
  LAYER_OVERLAY_SPECS,
  type ExtraOverlayId,
} from './mcp/layerApis';
import { buildProfileGeoJson, type GeoJsonFeatureCollection } from './mcp/mapBuilder';
import {
  createEmptyProfile,
  LAYER_META,
  QUICK_PICK_LOCATIONS,
} from './mcp/presets';
import { getLayerLegendScale, sampleLivePrecipMmPerHr } from './mcp/spatialFields';
import type { DrawnSquareBounds } from './mcp/terrain3d';
import { InsightsSheet } from './components/InsightsSheet';
import { LayersSheet } from './components/LayersSheet';
import { MapCanvas, type BaseMapId } from './components/MapCanvas';
import { MapLegendSheet } from './components/MapLegendSheet';
import { McpSheet } from './components/McpSheet';
import { Terrain3DModal } from './components/Terrain3DModal';
import { TopHud, type PresetKey } from './components/TopHud';

type SheetId = 'layers' | 'insights' | 'mcp' | null;

const INITIAL_LAYERS: Record<LayerId, boolean> = Object.fromEntries(
  LAYER_META.map((m) => [m.id, true])
) as Record<LayerId, boolean>;

const INITIAL_EXTRA_OVERLAYS: Record<ExtraOverlayId, boolean> = {
  bhuvan_lulc_1516: false,
  bhuvan_lulc_1112: false,
  bhuvan_geomorphology: false,
  bhuvan_wasteland: false,
  esri_hillshade: false,
};

const QUICK_FIELDS: Array<{ id: LayerId; label: string }> = [
  { id: 'aqi', label: 'AQI' },
  { id: 'wind', label: 'Wind' },
  { id: 'rainfall', label: 'Rain' },
  { id: 'groundwater', label: 'Aquifer' },
  { id: 'minerals', label: 'Minerals' },
  { id: 'soil', label: 'Soil' },
  { id: 'crops', label: 'Crops' },
  { id: 'forest', label: 'Forest' },
  { id: 'surface_water', label: 'Water' },
  { id: 'infra', label: 'Infra' },
];

const INITIAL_SELECTED_APIS: Record<LayerId, string> = Object.fromEntries(
  LAYER_META.map((m) => [m.id, LAYER_OVERLAY_SPECS[m.id].defaultApiId])
) as Record<LayerId, string>;

export default function App() {
  const [profile, setProfile] = useState<AreaProfile>(() => createEmptyProfile());
  const [activePreset, setActivePreset] = useState<PresetKey | null>(null);
  const [openSheet, setOpenSheet] = useState<SheetId>(null);
  const [spotlightOpen, setSpotlightOpen] = useState(false);
  const [legendOpen, setLegendOpen] = useState(false);
  const [drawSquareMode, setDrawSquareMode] = useState(false);
  const [drawnSquare, setDrawnSquare] = useState<DrawnSquareBounds | null>(null);
  const [terrain3dOpen, setTerrain3dOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [loadingLayerId, setLoadingLayerId] = useState<LayerId | null>(null);
  const [candidates, setCandidates] = useState<PlaceCandidate[]>([]);

  const [baseMap, setBaseMap] = useState<BaseMapId>('street');
  const [activeExtraOverlays, setActiveExtraOverlays] =
    useState<Record<ExtraOverlayId, boolean>>(INITIAL_EXTRA_OVERLAYS);
  const [overlayOpacity, setOverlayOpacity] = useState(0.78);
  const [enabledLayers, setEnabledLayers] = useState<Record<LayerId, boolean>>(INITIAL_LAYERS);
  const [focusedLayer, setFocusedLayer] = useState<LayerId | null>(null);
  const [focusedFeature, setFocusedFeature] = useState<FeaturePin | null>(null);
  const [selectedApiByLayer, setSelectedApiByLayer] =
    useState<Record<LayerId, string>>(INITIAL_SELECTED_APIS);
  const [showStencil, setShowStencil] = useState(true);
  const [showSoilMoisture, setShowSoilMoisture] = useState(false);
  const [wmsCapabilities, setWmsCapabilities] = useState<Record<string, WmsOverlayCapability>>({});

  const [customGeoJson, setCustomGeoJson] = useState<GeoJsonFeatureCollection | null>(null);
  const [customGeoInfo, setCustomGeoInfo] = useState<GeoJsonInspection | null>(null);
  const [liveSpatialGrid, setLiveSpatialGrid] = useState<LiveSpatialGrid | null>(null);

  const [toastMsg, setToastMsg] = useState('');
  const [toastVisible, setToastVisible] = useState(false);
  const [gmpQuotaExceeded, setGmpQuotaExceeded] = useState(false);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const onQuotaExceeded = () => setGmpQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  // Probe ISRO Bhuvan WMS GetCapabilities once on mount (cached 24h on server)
  useEffect(() => {
    let cancelled = false;
    fetch('/api/wms/capabilities')
      .then((res) => (res.ok ? (res.json() as Promise<WmsCapabilitiesResponse>) : null))
      .then((data) => {
        if (!cancelled && data?.overlays) {
          setWmsCapabilities(data.overlays);
        }
      })
      .catch(() => {
        // Ignore transient probe error; toggles remain usable unless marked unavailable
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setToastVisible(true);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastVisible(false), 2600);
  }, []);

  // Keyboard shortcuts: ⌘K / Ctrl+K opens Spotlight, Escape closes panels
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpenSheet(null);
        setLegendOpen(false);
        setSpotlightOpen((prev) => !prev);
      } else if (e.key === 'Escape') {
        setSpotlightOpen(false);
        setLegendOpen(false);
        setOpenSheet(null);
        setDrawSquareMode(false);
        setTerrain3dOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const fetchLiveProfile = useCallback(
    async (placeOrCoords: string, displayHint?: string) => {
      setIsLoading(true);
      showToast(`Fetching live MCP layers for ${displayHint ?? placeOrCoords}...`);
      try {
        const res = await fetch(
          `/api/profile?q=${encodeURIComponent(placeOrCoords)}&radius_km=2`
        );
        if (!res.ok) {
          const err = await res.json().catch(() => ({ error: 'Profile lookup failed' }));
          throw new Error(err.error || 'Profile lookup failed');
        }
        const liveProfile: AreaProfile = await res.json();
        setProfile(liveProfile);
        setCandidates([]);
        showToast(`Live profile loaded for ${liveProfile.place.short_name}`);
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'Live API unavailable — keeping current profile'
        );
      } finally {
        setIsLoading(false);
      }
    },
    [showToast]
  );

  const handleFetchLayerLive = useCallback(
    async (layerId: LayerId, providerOverride?: string) => {
      const spec = LAYER_OVERLAY_SPECS[layerId];
      const provider = providerOverride ?? selectedApiByLayer[layerId] ?? spec.defaultApiId;
      // Always pass exact coordinates so single-layer refreshes never re-geocode the current location.
      const placeArg = `${profile.place.lat},${profile.place.lon}`;

      setLoadingLayerId(layerId);
      showToast(`Fetching ${spec.label} via ${spec.mcpTool}...`);
      try {
        const res = await fetch('/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: Date.now(),
            method: 'tools/call',
            params: {
              name: spec.mcpTool,
              arguments: {
                place_or_coords: placeArg,
                radius_km: profile.radius_km,
                provider,
              },
            },
          }),
        });
        const rpc = await res.json();
        const structured = rpc.result?.structuredContent as
          | { result?: LayerResult<unknown> }
          | undefined;
        const freshLayer = structured?.result;
        if (!freshLayer) {
          throw new Error(`No structured payload from ${spec.mcpTool}`);
        }

        setProfile((prev) => {
          const updatedLayers = {
            ...prev.layers,
            [layerId]: freshLayer,
          } as AreaProfile['layers'];

          // Replace map markers for mapped vector layers when live features return
          let updatedMarkers = prev.markers;
          const valObj = freshLayer.value as { features?: FeaturePin[] } | null;
          if (valObj && Array.isArray(valObj.features)) {
            const newPins: MapMarker[] = valObj.features.slice(0, 40).map((f) => ({
              layer: layerId,
              name: f.name,
              category: f.category,
              lat: f.lat,
              lon: f.lon,
              osm_id: f.osm_id,
              unnamed: f.unnamed,
              geometry: f.geometry,
            }));
            updatedMarkers = [...prev.markers.filter((m) => m.layer !== layerId), ...newPins];
          }

          return {
            ...prev,
            generated_at: new Date().toISOString(),
            layers: updatedLayers,
            markers: updatedMarkers,
          };
        });

        setEnabledLayers((prev) => ({ ...prev, [layerId]: true }));
        showToast(`${spec.label} updated (${freshLayer.provenance.source})`);
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : `Live fetch failed for ${spec.label}`
        );
      } finally {
        setLoadingLayerId(null);
      }
    },
    [profile.place.lat, profile.place.lon, profile.radius_km, selectedApiByLayer, showToast]
  );

  const handleChangeLayerApi = useCallback(
    (layerId: LayerId, apiId: string) => {
      setSelectedApiByLayer((prev) => ({ ...prev, [layerId]: apiId }));
      void handleFetchLayerLive(layerId, apiId);
    },
    [handleFetchLayerLive]
  );

  const handleSoloLayer = useCallback(
    (layerId: LayerId) => {
      if (focusedLayer === layerId) {
        setFocusedLayer(null);
        setEnabledLayers(INITIAL_LAYERS);
        showToast('Showing all 10 thematic layers');
        return;
      }
      setFocusedLayer(layerId);
      const onlyOne = Object.fromEntries(
        LAYER_META.map((m) => [m.id, m.id === layerId])
      ) as Record<LayerId, boolean>;
      setEnabledLayers(onlyOne);
      // Auto-enable Bhuvan LULC when soloing forest ONLY if GetCapabilities verified it is available
      if (layerId === 'forest' && wmsCapabilities.bhuvan_lulc_1516?.available === true) {
        setActiveExtraOverlays((prev) =>
          prev.bhuvan_lulc_1516 ? prev : { ...prev, bhuvan_lulc_1516: true }
        );
      }
      showToast(`Solo overlay: ${LAYER_OVERLAY_SPECS[layerId].label}`);
    },
    [focusedLayer, showToast, wmsCapabilities]
  );

  const handleToggleExtraOverlay = useCallback(
    (id: ExtraOverlayId, enabled: boolean) => {
      setActiveExtraOverlays((prev) => ({ ...prev, [id]: enabled }));
      const spec = EXTRA_OVERLAYS.find((o) => o.id === id);
      if (spec) {
        showToast(`${enabled ? 'Enabled' : 'Hidden'} ${spec.label}`);
      }
    },
    [showToast]
  );

  const handleSelectPreset = useCallback(
    (key: PresetKey) => {
      const pick = QUICK_PICK_LOCATIONS[key];
      setActivePreset(key);
      setCandidates([]);
      setSpotlightOpen(false);
      void fetchLiveProfile(pick.coordsQuery, pick.title);
    },
    [fetchLiveProfile]
  );

  // Auto-fetch the default Maharashtra location live on initial boot (zero hard-coded telemetry)
  const didBootFetchRef = useRef(false);
  useEffect(() => {
    if (didBootFetchRef.current) return;
    didBootFetchRef.current = true;
    const initial = QUICK_PICK_LOCATIONS.waksai;
    setActivePreset('waksai');
    void fetchLiveProfile(initial.coordsQuery, initial.title);
  }, [fetchLiveProfile]);

  const handleSearchQuery = useCallback(
    async (query: string) => {
      setActivePreset(null);
      setIsLoading(true);
      try {
        const res = await fetch(`/api/geocode?q=${encodeURIComponent(query)}`);
        if (!res.ok) throw new Error('Geocoder failed');
        const data: { candidates: PlaceCandidate[] } = await res.json();
        if (!data.candidates || data.candidates.length === 0) {
          showToast(`No Maharashtra match for "${query}"`);
          setIsLoading(false);
          return;
        }
        if (data.candidates.length > 1) {
          setCandidates(data.candidates);
          setIsLoading(false);
          showToast(`Found ${data.candidates.length} candidates — choose one`);
          return;
        }
        setSpotlightOpen(false);
        const target = data.candidates[0];
        await fetchLiveProfile(`${target.lat},${target.lon}`, target.short_name);
      } catch {
        setIsLoading(false);
        showToast('Geocoder unavailable — click directly on the map');
      }
    },
    [fetchLiveProfile, showToast]
  );

  const handleSelectCandidate = useCallback(
    (c: PlaceCandidate) => {
      setActivePreset(null);
      setSpotlightOpen(false);
      void fetchLiveProfile(`${c.lat},${c.lon}`, c.short_name);
    },
    [fetchLiveProfile]
  );

  const handleMapClick = useCallback(
    (lat: number, lon: number) => {
      setSpotlightOpen(false);
      setActivePreset(null);
      const coords = `${lat.toFixed(5)},${lon.toFixed(5)}`;
      void fetchLiveProfile(coords, `Pinned (${lat.toFixed(4)}, ${lon.toFixed(4)})`);
    },
    [fetchLiveProfile]
  );

  const handleToggleSheet = (sheet: Exclude<SheetId, null>) => {
    setSpotlightOpen(false);
    setLegendOpen(false);
    setOpenSheet((prev) => (prev === sheet ? null : sheet));
  };

  const handleToggleLayer = (id: LayerId, checked: boolean) => {
    setFocusedLayer(null);
    setEnabledLayers((prev) => ({ ...prev, [id]: checked }));
    showToast(`${checked ? 'Displayed' : 'Hidden'} ${LAYER_OVERLAY_SPECS[id].label} overlay`);
  };

  const handleToggleAllLayers = () => {
    setFocusedLayer(null);
    const anyOff = LAYER_META.some((m) => !enabledLayers[m.id]);
    const next = Object.fromEntries(LAYER_META.map((m) => [m.id, anyOff])) as Record<
      LayerId,
      boolean
    >;
    setEnabledLayers(next);
  };

  const handleUploadGeoJson = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await fetch('/api/geojson/inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ geojson: parsed }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Invalid GeoJSON' }));
        throw new Error(err.error || 'Invalid GeoJSON');
      }
      const data: { inspection: GeoJsonInspection; normalized: GeoJsonFeatureCollection } =
        await res.json();
      setCustomGeoJson(data.normalized);
      setCustomGeoInfo(data.inspection);
      showToast(`Loaded ${data.inspection.feature_count} GeoJSON features`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to parse GeoJSON file');
    }
  };

  const handleExportGeoJson = () => {
    const fc = buildProfileGeoJson(profile, enabledLayers, customGeoJson?.features);
    const blob = new Blob([JSON.stringify(fc, null, 2)], { type: 'application/geo+json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${profile.place.district.toLowerCase().replace(/\s+/g, '_')}_geo_mcp.geojson`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Exported GeoJSON (${fc.features.length} features)`);
  };

  const activeExtraNames = EXTRA_OVERLAYS.filter((o) => activeExtraOverlays[o.id]).map((o) =>
    o.label.replace('ISRO Bhuvan 1:50K ', 'Bhuvan ').replace('ISRO Bhuvan ', 'Bhuvan ')
  );
  const enabledLayerCount = LAYER_META.filter((m) => enabledLayers[m.id]).length;

  return (
    <main className="relative h-screen min-h-[560px] w-full overflow-hidden bg-[#f4f4f1]">
      {gmpQuotaExceeded && (
        <div className="sticky top-0 z-[1100] border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-center text-xs text-amber-900 shadow-sm md:text-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/documentation/javascript/error-messages"
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-amber-950 underline hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}
      <MapCanvas
        profile={profile}
        baseMap={baseMap}
        activeExtraOverlays={activeExtraOverlays}
        wmsCapabilities={wmsCapabilities}
        overlayOpacity={overlayOpacity}
        enabledLayers={enabledLayers}
        focusedLayer={focusedLayer}
        focusedFeature={focusedFeature}
        showStencil={showStencil}
        showSoilMoisture={showSoilMoisture}
        liveSpatialGrid={liveSpatialGrid}
        customGeoJson={customGeoJson}
        drawSquareMode={drawSquareMode}
        drawnSquare={drawnSquare}
        onSquareChange={(sq, completed) => {
          setDrawnSquare(sq);
          if (completed && sq) {
            setDrawSquareMode(false);
            showToast(
              `Selected ${sq.spanKm.toFixed(1)} × ${sq.spanKm.toFixed(1)} km square — click Make 3D`
            );
          }
        }}
        onMapClick={handleMapClick}
        onLiveGridChange={setLiveSpatialGrid}
      />

      {/* Draw-Square Mode Instruction Banner (top-center below search bar) */}
      {drawSquareMode && (
        <div className="pointer-events-auto fixed top-[74px] left-1/2 z-[1000] flex -translate-x-1/2 items-center gap-2.5 rounded-full border border-[#1d4ed8] bg-[#141619] px-4 py-2 text-[12.5px] font-medium text-white shadow-[0_12px_30px_rgba(20,22,25,0.24)]">
          <SquareDashed className="h-4 w-4 shrink-0 text-[#60a5fa]" />
          <span>Click &amp; drag on the map to draw a square for 3D terrain</span>
          <button
            type="button"
            onClick={() => setDrawSquareMode(false)}
            className="ml-1 inline-flex h-6 cursor-pointer items-center gap-1 rounded-full bg-white/15 px-2.5 text-[11.5px] font-medium text-white transition-colors hover:bg-white/25"
          >
            <X className="h-3 w-3" />
            <span>Cancel</span>
          </button>
        </div>
      )}

      <TopHud
        profile={profile}
        activePreset={activePreset}
        spotlightOpen={spotlightOpen}
        legendOpen={legendOpen}
        isLoading={isLoading}
        candidates={candidates}
        onToggleSpotlight={(open) => {
          if (open) {
            setOpenSheet(null);
            setLegendOpen(false);
          }
          setSpotlightOpen(open);
        }}
        onToggleLegend={() => {
          setSpotlightOpen(false);
          setOpenSheet(null);
          setLegendOpen((prev) => !prev);
        }}
        onSelectPreset={handleSelectPreset}
        onSearchQuery={handleSearchQuery}
        onSelectCandidate={handleSelectCandidate}
        onOpenInsights={() => handleToggleSheet('insights')}
      />

      {legendOpen && (
        <MapLegendSheet
          radiusKm={profile.radius_km}
          enabledLayers={enabledLayers}
          focusedLayer={focusedLayer}
          activeExtraOverlays={activeExtraOverlays}
          showStencil={showStencil}
          onSoloLayer={handleSoloLayer}
          onShowAllLayers={() => {
            setFocusedLayer(null);
            setEnabledLayers({ ...INITIAL_LAYERS });
          }}
          onClose={() => setLegendOpen(false)}
        />
      )}

      {/* Dynamic Spatial Field Switcher & Color-Scale Legend (bottom-left on desktop) */}
      {(() => {
        const activeScaleLayer =
          focusedLayer ??
          (enabledLayerCount === 1
            ? (LAYER_META.find((m) => enabledLayers[m.id])?.id ?? null)
            : null);
        const legendScale = activeScaleLayer
          ? getLayerLegendScale(activeScaleLayer, profile, liveSpatialGrid)
          : null;
        const isLiveGridActive =
          Boolean(liveSpatialGrid?.live) && liveSpatialGrid?.layer === activeScaleLayer;

        const liveRainMmHr =
          activeScaleLayer === 'rainfall'
            ? sampleLivePrecipMmPerHr(profile.place.lat, profile.place.lon, liveSpatialGrid)
            : null;
        const forestFeatureCount = profile.layers.forest.value?.features.length ?? 0;
        const isForestEmpty =
          activeScaleLayer === 'forest' &&
          forestFeatureCount === 0 &&
          (!activeExtraOverlays.bhuvan_lulc_1516 ||
            wmsCapabilities.bhuvan_lulc_1516?.available === false);

        return (
          <div className="pointer-events-auto absolute bottom-11 left-4 z-[850] hidden w-[364px] flex-col gap-2 rounded-[14px] border border-[rgba(20,22,25,0.10)] bg-[rgba(255,255,255,0.94)] px-3 py-2.5 text-[11.5px] shadow-[0_4px_16px_rgba(20,22,25,0.10)] backdrop-blur-md lg:flex">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-semibold text-[#141619]">
                {legendScale ? legendScale.title : `Clean Map · Live Wind & Pins (${enabledLayerCount}/10)`}
              </span>
              {activeScaleLayer && (
                <button
                  type="button"
                  onClick={() => {
                    setFocusedLayer(null);
                    setEnabledLayers({ ...INITIAL_LAYERS });
                  }}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[11px] font-medium text-[#1d4ed8] hover:underline"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Reset</span>
                </button>
              )}
            </div>

            {legendScale ? (
              <div className="flex flex-col gap-1.5">
                <div
                  className="h-2 w-full rounded-full border border-[rgba(20,22,25,0.08)]"
                  style={{ background: legendScale.cssGradient }}
                />
                <div className="font-mono-tabular flex items-center justify-between text-[10px] text-[#434954]">
                  {legendScale.ticks.map((tick) => (
                    <span key={tick}>{tick}</span>
                  ))}
                </div>
                <div className="text-[10.5px] leading-[1.35] text-[#434954]">
                  {legendScale.description}
                </div>

                {/* Separate toggleable live Soil Moisture channel on Soil overlay */}
                {activeScaleLayer === 'soil' && (
                  <div className="flex flex-col gap-1 rounded-[8px] border border-[rgba(20,22,25,0.08)] bg-[#f8f9fa] px-2 py-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10.5px] font-medium text-[#141619]">
                        Soil moisture (0–1 cm)
                      </span>
                      <button
                        type="button"
                        data-testid="toggle-soil-moisture"
                        aria-pressed={showSoilMoisture}
                        onClick={() => setShowSoilMoisture((prev) => !prev)}
                        className={`h-5 cursor-pointer rounded-[5px] px-2 text-[10px] font-semibold transition-colors ${
                          showSoilMoisture
                            ? 'bg-[#0369a1] text-white'
                            : 'border border-[rgba(20,22,25,0.16)] bg-white text-[#434954] hover:text-[#141619]'
                        }`}
                      >
                        {showSoilMoisture ? 'On' : 'Off'}
                      </button>
                    </div>
                    {showSoilMoisture && (
                      <div data-testid="soil-moisture-legend" className="flex flex-col gap-0.5">
                        <div
                          className="h-1.5 w-full rounded-full"
                          style={{
                            background:
                              'linear-gradient(90deg, #fef3c7 0%, #7dd3fc 35%, #0ea5e9 70%, #0369a1 100%)',
                          }}
                        />
                        <div className="font-mono-tabular flex items-center justify-between text-[9.5px] text-[#434954]">
                          <span>0.00</span>
                          <span>0.15</span>
                          <span>0.30</span>
                          <span>0.45 m³/m³</span>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Separate live instantaneous precipitation readout on Rainfall overlay */}
                {activeScaleLayer === 'rainfall' && (
                  <div
                    data-testid="rainfall-live-badge"
                    className="font-mono-tabular flex items-center justify-between rounded-[7px] border border-blue-200 bg-blue-50/70 px-2 py-1 text-[10.5px] text-[#1e3a8a]"
                  >
                    <span className="font-medium">
                      {liveRainMmHr !== null
                        ? `Now: ${liveRainMmHr.toFixed(1)} mm/h`
                        : 'Now: waiting for Open-Meteo grid'}
                    </span>
                    <span className="text-[10px] text-[#434954]">
                      {liveRainMmHr !== null && liveRainMmHr > 0.1
                        ? 'raining (animated)'
                        : 'dry (static)'}
                    </span>
                  </div>
                )}

                {/* Explicit No live telemetry badge on Groundwater overlay */}
                {activeScaleLayer === 'groundwater' && (
                  <div
                    data-testid="groundwater-no-telemetry"
                    className="rounded-[7px] border border-amber-300 bg-amber-50 px-2 py-1 text-[10.5px] font-medium text-amber-900"
                  >
                    No live telemetry · District aquifer classification only
                  </div>
                )}

                {/* Explicit empty state when Forest has 0 OSM polygons and Bhuvan WMS is off/unavailable */}
                {isForestEmpty && (
                  <div
                    data-testid="forest-empty-state"
                    className="rounded-[7px] border border-[rgba(20,22,25,0.12)] bg-[#f8f8f5] px-2 py-1 text-[10.5px] text-[#434954]"
                  >
                    No forest data: 0 OSM polygons in radius;{' '}
                    {wmsCapabilities.bhuvan_lulc_1516?.available === false
                      ? 'Bhuvan LULC WMS unavailable'
                      : 'Bhuvan LULC WMS off'}
                  </div>
                )}

                <div
                  data-testid="overlay-data-source"
                  className="flex items-center gap-1.5 truncate text-[10px] font-medium text-[#6c7380]"
                >
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      isLiveGridActive ? 'bg-[#16a34a]' : 'bg-[#1d4ed8]'
                    }`}
                  />
                  <span className="truncate">Data: {legendScale.dataSource}</span>
                </div>
              </div>
            ) : (
              <div className="truncate text-[10.5px] text-[#6c7380]">
                {activeExtraNames.length > 0
                  ? `WMS active: ${activeExtraNames.join(' · ')}`
                  : 'Pick an overlay below to inspect modeled, atlas, or mapped OSM layers'}
              </div>
            )}

            {/* Quick 1-click spatial field switcher (all 10 overlays) */}
            <div className="grid grid-cols-5 gap-1 border-t border-[rgba(20,22,25,0.07)] pt-2">
              {QUICK_FIELDS.map((qf) => {
                const isActive = activeScaleLayer === qf.id;
                return (
                  <button
                    key={qf.id}
                    type="button"
                    onClick={() => handleSoloLayer(qf.id)}
                    className={`h-6 cursor-pointer rounded-[6px] px-1 text-[10.5px] font-medium transition-colors ${
                      isActive
                        ? 'bg-[#141619] text-white'
                        : 'bg-[#f2f2ee] text-[#434954] hover:bg-[#e7e7e1] hover:text-[#141619]'
                    }`}
                  >
                    {qf.label}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* Bottom Floating Pill Dock + Single Expandable Sheet */}
      <div className="pointer-events-none absolute bottom-8 left-1/2 z-[950] flex w-[min(660px,calc(100%-24px))] -translate-x-1/2 flex-col items-center gap-3 sm:bottom-5">
        {openSheet === 'layers' && (
          <div className="pointer-events-auto w-full">
            <LayersSheet
              profile={profile}
              baseMap={baseMap}
              activeExtraOverlays={activeExtraOverlays}
              wmsCapabilities={wmsCapabilities}
              overlayOpacity={overlayOpacity}
              enabledLayers={enabledLayers}
              focusedLayer={focusedLayer}
              selectedApiByLayer={selectedApiByLayer}
              loadingLayerId={loadingLayerId}
              showStencil={showStencil}
              customGeoInfo={customGeoInfo}
              onChangeBaseMap={setBaseMap}
              onToggleExtraOverlay={handleToggleExtraOverlay}
              onChangeOverlayOpacity={setOverlayOpacity}
              onToggleLayer={handleToggleLayer}
              onSoloLayer={handleSoloLayer}
              onChangeLayerApi={handleChangeLayerApi}
              onFetchLayerLive={(id) => void handleFetchLayerLive(id)}
              onToggleAllLayers={handleToggleAllLayers}
              onToggleStencil={setShowStencil}
              onUploadGeoJson={handleUploadGeoJson}
              onClearGeoJson={() => {
                setCustomGeoJson(null);
                setCustomGeoInfo(null);
                showToast('Cleared custom GeoJSON layer');
              }}
              onClose={() => setOpenSheet(null)}
            />
          </div>
        )}

        {openSheet === 'insights' && (
          <div className="pointer-events-auto w-full">
            <InsightsSheet
              profile={profile}
              enabledLayers={enabledLayers}
              focusedLayer={focusedLayer}
              wmsCapabilities={wmsCapabilities}
              isLoading={isLoading}
              loadingLayerId={loadingLayerId}
              onRefreshLive={() => {
                // Always pass exact coordinates so refreshes never drift via re-geocoding.
                const query = `${profile.place.lat},${profile.place.lon}`;
                void fetchLiveProfile(query, profile.place.short_name);
              }}
              onFetchLayerLive={(id) => void handleFetchLayerLive(id)}
              onSoloLayer={handleSoloLayer}
              onShowAllLayers={() => {
                setFocusedLayer(null);
                setEnabledLayers({ ...INITIAL_LAYERS });
              }}
              onFocusFeature={(feature) => {
                setFocusedFeature(feature);
                setOpenSheet(null);
                showToast(`Focused ${feature.name} on map`);
              }}
              onClose={() => setOpenSheet(null)}
            />
          </div>
        )}

        {openSheet === 'mcp' && (
          <div className="pointer-events-auto w-full">
            <McpSheet
              profile={profile}
              onToast={showToast}
              onClose={() => setOpenSheet(null)}
            />
          </div>
        )}

        {/* Floating Action Bar Appearing Immediately After Drawing a Square on the Map */}
        {drawnSquare && !drawSquareMode && !openSheet && (
          <div
            role="region"
            aria-label="Selected square 3D actions"
            className="pointer-events-auto flex flex-wrap items-center justify-center gap-2 rounded-full border border-[rgba(29,78,216,0.28)] bg-[rgba(255,255,255,0.97)] px-3 py-1.5 shadow-[0_12px_30px_rgba(20,22,25,0.16)]"
          >
            <span className="font-mono-tabular flex items-center gap-1.5 pl-1 text-[12px] font-medium text-[#141619]">
              <SquareDashed className="h-3.5 w-3.5 text-[#1d4ed8]" />
              <span>
                {drawnSquare.spanKm.toFixed(1)} × {drawnSquare.spanKm.toFixed(1)} km square
              </span>
            </span>

            <button
              type="button"
              onClick={() => setTerrain3dOpen(true)}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full bg-[#1d4ed8] px-3.5 text-[12.5px] font-semibold text-white shadow-xs transition-colors hover:bg-[#1e40af]"
            >
              <Mountain className="h-3.5 w-3.5" />
              <span>Make 3D Model</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setDrawnSquare(null);
                setDrawSquareMode(true);
              }}
              className="inline-flex h-8 cursor-pointer items-center rounded-full bg-[#f2f2ee] px-3 text-[12px] font-medium text-[#434954] transition-colors hover:bg-[#e5e5df] hover:text-[#141619]"
            >
              Redraw
            </button>

            <button
              type="button"
              onClick={() => setDrawnSquare(null)}
              aria-label="Clear drawn square"
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[#6c7380] transition-colors hover:bg-[#f2f2ee] hover:text-[#141619]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <nav
          aria-label="Map tools dock"
          className="pointer-events-auto inline-flex items-center gap-1 rounded-full border border-[rgba(20,22,25,0.10)] bg-[rgba(255,255,255,0.94)] p-1.5 shadow-[0_14px_36px_rgba(20,22,25,0.14)] backdrop-blur-xl"
        >
          <button
            type="button"
            onClick={() => handleToggleSheet('layers')}
            aria-expanded={openSheet === 'layers'}
            className={`inline-flex h-[38px] cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] font-medium whitespace-nowrap transition-colors sm:px-3.5 ${
              openSheet === 'layers'
                ? 'bg-[#141619] text-white'
                : 'text-[#434954] hover:bg-[#f2f2ee] hover:text-[#141619]'
            }`}
          >
            <Layers className="h-4 w-4 shrink-0" />
            <span className="hidden sm:inline">Layers</span>
          </button>

          <button
            type="button"
            onClick={() => handleToggleSheet('insights')}
            aria-expanded={openSheet === 'insights'}
            className={`inline-flex h-[38px] cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] font-medium whitespace-nowrap transition-colors sm:px-3.5 ${
              openSheet === 'insights'
                ? 'bg-[#141619] text-white'
                : 'text-[#434954] hover:bg-[#f2f2ee] hover:text-[#141619]'
            }`}
          >
            <BarChart3 className="h-4 w-4 shrink-0" />
            <span className="hidden sm:inline">Insights</span>
          </button>

          <button
            type="button"
            onClick={() => handleToggleSheet('mcp')}
            aria-expanded={openSheet === 'mcp'}
            className={`inline-flex h-[38px] cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] font-medium whitespace-nowrap transition-colors sm:px-3.5 ${
              openSheet === 'mcp'
                ? 'bg-[#141619] text-white'
                : 'text-[#434954] hover:bg-[#f2f2ee] hover:text-[#141619]'
            }`}
          >
            <Terminal className="h-4 w-4 shrink-0" />
            <span className="hidden sm:inline">MCP JSON</span>
          </button>

          <div className="mx-0.5 h-5 w-px bg-[rgba(20,22,25,0.10)]" aria-hidden="true" />

          <button
            type="button"
            onClick={() => {
              setSpotlightOpen(false);
              setLegendOpen(false);
              setOpenSheet(null);
              if (drawSquareMode) {
                setDrawSquareMode(false);
              } else {
                setDrawnSquare(null);
                setDrawSquareMode(true);
              }
            }}
            aria-pressed={drawSquareMode}
            aria-label="Draw square on map for 3D terrain"
            className={`inline-flex h-[38px] cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] font-medium whitespace-nowrap transition-colors sm:px-3.5 ${
              drawSquareMode
                ? 'bg-[#1d4ed8] text-white'
                : 'bg-[#eff6ff] text-[#1d4ed8] hover:bg-[#dbeafe]'
            }`}
          >
            <SquareDashed className="h-4 w-4 shrink-0" />
            <span className="hidden sm:inline">{drawSquareMode ? 'Drawing…' : 'Draw 3D'}</span>
          </button>

          <button
            type="button"
            onClick={handleExportGeoJson}
            aria-label="Export GeoJSON"
            className="inline-flex h-[38px] cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] font-medium whitespace-nowrap text-[#434954] transition-colors hover:bg-[#f2f2ee] hover:text-[#141619] sm:px-3.5"
          >
            <Download className="h-4 w-4 shrink-0" />
            <span className="hidden sm:inline">GeoJSON</span>
          </button>
        </nav>
      </div>

      {terrain3dOpen && (
        <Terrain3DModal
          profile={profile}
          focusedLayer={focusedLayer}
          customSquare={drawnSquare}
          onClose={() => setTerrain3dOpen(false)}
          onToast={showToast}
        />
      )}

      {/* Transient High-Contrast Toast */}
      <div
        role="status"
        aria-live="polite"
        className={`pointer-events-none fixed top-[72px] left-1/2 z-[1200] -translate-x-1/2 rounded-full bg-[#141619] px-3.5 py-2 text-[12.5px] text-white shadow-[0_14px_36px_rgba(20,22,25,0.14)] transition-all duration-150 ${
          toastVisible ? 'translate-y-0 opacity-100' : '-translate-y-2 opacity-0'
        }`}
      >
        {toastMsg}
      </div>
    </main>
  );
}
