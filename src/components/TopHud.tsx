import { Compass, Loader2, MapPin, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AreaProfile, PlaceCandidate } from '../types/geo';
import { QUICK_PICK_LOCATIONS, type QuickPickKey } from '../mcp/presets';

export type PresetKey = QuickPickKey;

interface TopHudProps {
  profile: AreaProfile;
  activePreset: PresetKey | null;
  spotlightOpen: boolean;
  legendOpen: boolean;
  isLoading: boolean;
  candidates: PlaceCandidate[];
  onToggleSpotlight: (open: boolean) => void;
  onToggleLegend: () => void;
  onSelectPreset: (key: PresetKey) => void;
  onSearchQuery: (query: string) => void;
  onSelectCandidate: (candidate: PlaceCandidate) => void;
  onOpenInsights: () => void;
}

const QUICK_PICK_CARDS = Object.values(QUICK_PICK_LOCATIONS);

export function TopHud({
  profile,
  activePreset,
  spotlightOpen,
  legendOpen,
  isLoading,
  candidates,
  onToggleSpotlight,
  onToggleLegend,
  onSelectPreset,
  onSearchQuery,
  onSelectCandidate,
  onOpenInsights,
}: TopHudProps) {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (spotlightOpen) {
      const id = window.setTimeout(() => inputRef.current?.focus(), 40);
      return () => window.clearTimeout(id);
    }
  }, [spotlightOpen]);

  const elev = profile.terrain.value?.elevation_m;
  const aqiVal = profile.layers.aqi.value;
  const windVal = profile.layers.wind.value;
  const isSnapshot = Boolean(profile.is_snapshot);
  const snapshotDate =
    profile.snapshot_captured_at ||
    (profile.generated_at ? profile.generated_at.slice(0, 10) : 'unknown date');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    onSearchQuery(trimmed);
  };

  return (
    <header className="pointer-events-none absolute top-4 right-4 left-4 z-[900] flex items-start justify-between gap-3">
      {/* Interactive Compass Brand Pill — opens Map Markings & Overlay Key */}
      <button
        type="button"
        id="brand-legend-trigger"
        onClick={onToggleLegend}
        aria-expanded={legendOpen}
        aria-controls="map-legend-guide"
        aria-label="Maharashtra Geo MCP — Map markings and overlay guide"
        title="Click to view map markings & overlay guide"
        className={`pointer-events-auto inline-flex h-[44px] shrink-0 cursor-pointer items-center gap-2 rounded-full border bg-[rgba(255,255,255,0.94)] px-2 shadow-[0_2px_8px_rgba(20,22,25,0.08)] backdrop-blur-md transition-colors hover:bg-white md:pr-3.5 md:pl-2.5 ${
          legendOpen
            ? 'border-[#1d4ed8] ring-2 ring-[rgba(29,78,216,0.16)]'
            : 'border-[rgba(20,22,25,0.10)]'
        }`}
      >
        <span
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-white transition-colors ${
            legendOpen ? 'bg-[#1d4ed8]' : 'bg-[#141619]'
          }`}
          aria-hidden="true"
        >
          <Compass className="h-[15px] w-[15px]" />
        </span>
        <span className="hidden whitespace-nowrap text-[13.5px] font-semibold tracking-[-0.01em] text-[#141619] md:inline">
          Maharashtra Geo MCP
        </span>
      </button>

      {/* Expanding ⌘K Spotlight Command Pill */}
      <div className="pointer-events-auto relative min-w-[240px] flex-1 md:flex-[0_1_420px]">
        <button
          type="button"
          id="spotlight-trigger"
          aria-expanded={spotlightOpen}
          aria-controls="spotlight-panel"
          onClick={() => onToggleSpotlight(!spotlightOpen)}
          className="flex h-[44px] w-full cursor-pointer items-center justify-between gap-2.5 rounded-full border border-[rgba(20,22,25,0.10)] bg-[rgba(255,255,255,0.94)] pr-3 pl-3.5 shadow-[0_2px_8px_rgba(20,22,25,0.08)] backdrop-blur-md transition-opacity duration-150 hover:opacity-95"
        >
          <span className="flex min-w-0 items-center gap-2">
            {isLoading ? (
              <Loader2 className="h-[15px] w-[15px] shrink-0 animate-spin text-[#1d4ed8]" />
            ) : (
              <Search className="h-[15px] w-[15px] shrink-0 text-[#6c7380]" />
            )}
            <span className="truncate text-[13.5px] font-medium text-[#141619]">
              {profile.place.short_name}
            </span>
          </span>
          <span className="font-mono-tabular shrink-0 rounded-[8px] border border-[rgba(20,22,25,0.10)] bg-[#f2f2ee] px-1.5 py-0.5 text-[11px] text-[#434954]">
            ⌘K
          </span>
        </button>

        {isSnapshot && (
          <div
            data-testid="static-snapshot-badge"
            className="mt-1.5 flex items-center justify-center rounded-full border border-amber-300 bg-amber-50/95 px-3 py-1 text-[11px] font-medium text-amber-900 shadow-xs backdrop-blur-md"
          >
            Static example — captured {snapshotDate}, not live
          </div>
        )}

        {/* Spotlight Dropdown */}
        {spotlightOpen && (
          <div
            id="spotlight-panel"
            role="dialog"
            aria-label="Search Maharashtra location"
            className="absolute top-[52px] right-0 left-0 rounded-[18px] border border-[rgba(20,22,25,0.10)] bg-white p-3 shadow-[0_14px_36px_rgba(20,22,25,0.14)]"
          >
            <form onSubmit={handleSubmit} className="mb-3 flex gap-2">
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Town, village, 6-digit PIN, or lat,lon in Maharashtra"
                aria-label="Location query"
                className="h-9 flex-1 rounded-[8px] border border-[rgba(20,22,25,0.18)] bg-[#f2f2ee] px-3 text-[13px] text-[#141619] placeholder:text-[#6c7380]"
              />
              <button
                type="submit"
                disabled={isLoading}
                className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-[8px] bg-[#1d4ed8] px-3.5 text-[13px] font-medium text-white transition-opacity duration-150 hover:opacity-90 disabled:opacity-60"
              >
                Go
              </button>
            </form>

            {candidates.length > 1 && (
              <div className="mb-3 rounded-[10px] border border-[rgba(20,22,25,0.10)] bg-[#f2f2ee] p-2">
                <div className="mb-1.5 text-[11px] font-medium text-[#434954]">
                  Multiple Maharashtra matches found — select one:
                </div>
                <div className="flex flex-col gap-1">
                  {candidates.map((c) => (
                    <button
                      key={`${c.lat},${c.lon}`}
                      type="button"
                      onClick={() => onSelectCandidate(c)}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-[8px] bg-white px-2.5 py-1.5 text-left text-[12px] text-[#141619] hover:bg-[#e8efff]"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <MapPin className="h-3.5 w-3.5 shrink-0 text-[#1d4ed8]" />
                        <span className="truncate font-medium">{c.short_name}</span>
                      </span>
                      <span className="font-mono-tabular shrink-0 text-[11px] text-[#6c7380]">
                        {c.lat.toFixed(3)}, {c.lon.toFixed(3)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="mb-1.5 text-[11px] font-medium text-[#6c7380]">
              Quick picks (triggers live fetch)
            </div>
            <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Maharashtra quick picks">
              {QUICK_PICK_CARDS.map((p) => {
                const isActive = activePreset === p.key;
                return (
                  <button
                    key={p.key}
                    type="button"
                    onClick={() => {
                      setQuery(p.coordsQuery);
                      onSelectPreset(p.key);
                    }}
                    className={`cursor-pointer rounded-[8px] border px-2.5 py-2 text-left transition-colors duration-150 ${
                      isActive
                        ? 'border-[#1d4ed8] bg-[#e8efff]'
                        : 'border-[rgba(20,22,25,0.10)] bg-[#f2f2ee] hover:bg-[#eaeae5]'
                    }`}
                  >
                    <span className="block text-[12.5px] font-semibold text-[#141619]">
                      {p.title}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-[#6c7380]">{p.subtitle}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Compact Telemetry Pill */}
      <button
        type="button"
        onClick={onOpenInsights}
        aria-label="Open area insights"
        className="tabular pointer-events-auto hidden h-[44px] cursor-pointer items-center gap-3.5 rounded-full border border-[rgba(20,22,25,0.10)] bg-[rgba(255,255,255,0.94)] px-3.5 shadow-[0_2px_8px_rgba(20,22,25,0.08)] backdrop-blur-md transition-opacity duration-150 hover:opacity-92 md:inline-flex"
      >
        <span className="flex flex-col items-start leading-[1.15]">
          <span className="text-[10.5px] text-[#6c7380]">Elevation</span>
          <span className="text-[12.5px] font-semibold text-[#141619]">
            {elev !== undefined ? `${elev} m` : '—'}
          </span>
        </span>
        <span className="flex flex-col items-start leading-[1.15]">
          <span className="text-[10.5px] text-[#6c7380]">Live AQI</span>
          <span className="text-[12.5px] font-semibold text-[#141619]">
            {aqiVal?.eaqi !== null && aqiVal?.eaqi !== undefined
              ? `${aqiVal.eaqi} ${aqiVal.status_label}`
              : '—'}
          </span>
        </span>
        <span className="flex flex-col items-start leading-[1.15]">
          <span className="text-[10.5px] text-[#6c7380]">Wind</span>
          <span className="text-[12.5px] font-semibold text-[#141619]">
            {windVal?.speed_10m_kmh !== null && windVal?.speed_10m_kmh !== undefined
              ? `${windVal.speed_10m_kmh} km/h`
              : '—'}
          </span>
        </span>
      </button>
    </header>
  );
}
