import { Activity, Copy, Download, Play, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { AreaProfile, GovDatasetEntry, ProbeResult } from '../types/geo';
import { GOV_DATASET_CATALOG } from '../mcp/catalog';

interface McpSheetProps {
  profile: AreaProfile;
  onToast: (msg: string) => void;
  onClose: () => void;
}

type SubTab = 'inspector' | 'gov' | 'connect';

const INSPECTOR_TOOLS = [
  { id: 'get_maharashtra_area_profile', label: 'get_maharashtra_area_profile' },
  { id: 'geocode_maharashtra_area', label: 'geocode_maharashtra_area' },
  { id: 'get_mh_terrain', label: 'get_mh_terrain' },
  { id: 'get_mh_aqi', label: 'get_mh_aqi' },
  { id: 'get_mh_wind', label: 'get_mh_wind' },
  { id: 'get_mh_rainfall', label: 'get_mh_rainfall' },
  { id: 'get_mh_groundwater', label: 'get_mh_groundwater' },
  { id: 'get_mh_minerals', label: 'get_mh_minerals' },
  { id: 'get_mh_infra', label: 'get_mh_infra' },
  { id: 'get_mh_forest', label: 'get_mh_forest' },
  { id: 'get_mh_soil', label: 'get_mh_soil' },
  { id: 'get_mh_surface_water', label: 'get_mh_surface_water' },
  { id: 'get_mh_crops', label: 'get_mh_crops' },
  { id: 'generate_maharashtra_map', label: 'generate_maharashtra_map' },
  { id: 'list_gov_ministry_datasets', label: 'list_gov_ministry_datasets' },
  { id: 'query_data_gov_in', label: 'query_data_gov_in' },
];

export function McpSheet({ profile, onToast, onClose }: McpSheetProps) {
  const [subTab, setSubTab] = useState<SubTab>('inspector');
  const [selectedTool, setSelectedTool] = useState<string>('get_maharashtra_area_profile');
  const [detailMode, setDetailMode] = useState(false);
  const [livePayload, setLivePayload] = useState<unknown | null>(null);
  const [runningTool, setRunningTool] = useState(false);
  const [probes, setProbes] = useState<ProbeResult[] | null>(null);
  const [probing, setProbing] = useState(false);
  const [downloadingHtml, setDownloadingHtml] = useState(false);

  // Reset live override when location or tool changes so preview always reflects active place
  useEffect(() => {
    setLivePayload(null);
  }, [profile.place.lat, profile.place.lon, selectedTool]);

  const defaultPayload = useMemo(() => {
    if (selectedTool === 'get_maharashtra_area_profile') {
      return {
        jsonrpc: '2.0',
        tool: 'get_maharashtra_area_profile',
        result: profile,
      };
    }
    if (selectedTool === 'get_mh_terrain') {
      return { tool: 'get_mh_terrain', place: profile.place, result: profile.terrain };
    }
    if (selectedTool === 'geocode_maharashtra_area') {
      return {
        tool: 'geocode_maharashtra_area',
        candidates: [profile.place],
      };
    }
    if (selectedTool === 'list_gov_ministry_datasets') {
      return {
        tool: 'list_gov_ministry_datasets',
        total_sources: GOV_DATASET_CATALOG.length,
        datasets: GOV_DATASET_CATALOG,
      };
    }
    const layerKey = selectedTool.replace(/^get_mh_/, '') as keyof AreaProfile['layers'];
    if (layerKey in profile.layers) {
      return {
        tool: selectedTool,
        coordinates: [profile.place.lat, profile.place.lon],
        district: profile.place.district,
        result: profile.layers[layerKey],
      };
    }
    return {
      tool: selectedTool,
      hint: 'Click "Run live" to invoke this MCP tool via /mcp JSON-RPC.',
    };
  }, [profile, selectedTool]);

  const jsonText = useMemo(
    () => JSON.stringify(livePayload ?? defaultPayload, null, 2),
    [livePayload, defaultPayload]
  );

  const handleRunLiveTool = async () => {
    setRunningTool(true);
    try {
      const isRawPin = profile.place.short_name.startsWith('Pinned (');
      const placeArg = isRawPin
        ? `${profile.place.lat},${profile.place.lon}`
        : profile.place.short_name;
      const args: Record<string, unknown> = {
        place_or_coords: placeArg,
        radius_km: profile.radius_km,
        detail: detailMode,
      };
      if (selectedTool === 'query_data_gov_in') {
        args.resource_id = '9ef84268-d588-465a-a308-a864a43d0070';
        args.filters = { state: 'Maharashtra', district: profile.place.district };
      }

      const res = await fetch('/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: Date.now(),
          method: 'tools/call',
          params: { name: selectedTool, arguments: args },
        }),
      });
      const rpc = await res.json();
      setLivePayload(rpc.result?.structuredContent ?? rpc);
      onToast(`Executed ${selectedTool} via /mcp`);
    } catch {
      onToast('Failed to reach /mcp endpoint');
    } finally {
      setRunningTool(false);
    }
  };

  const handleCopy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast(label);
    } catch {
      onToast('Clipboard unavailable');
    }
  };

  const handleProbeProviders = async () => {
    setProbing(true);
    try {
      const res = await fetch('/api/probe');
      const data = await res.json();
      setProbes(data.providers ?? []);
      onToast('Completed live provider probe');
    } catch {
      onToast('Provider probe failed');
    } finally {
      setProbing(false);
    }
  };

  const handleDownloadStandaloneMap = async () => {
    setDownloadingHtml(true);
    try {
      const res = await fetch('/api/map/html', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile }),
      });
      if (!res.ok) throw new Error('Map generation failed');
      const html = await res.text();
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${profile.place.district.toLowerCase().replace(/\s+/g, '_')}_geo_mcp_map.html`;
      a.click();
      URL.revokeObjectURL(url);
      onToast('Downloaded standalone Leaflet HTML map');
    } catch {
      onToast('Could not generate standalone map');
    } finally {
      setDownloadingHtml(false);
    }
  };

  const mcpOrigin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const cursorConfig = JSON.stringify(
    {
      mcpServers: {
        'maharashtra-geo': {
          url: `${mcpOrigin}/mcp`,
        },
      },
    },
    null,
    2
  );

  return (
    <section
      id="sheet-mcp"
      aria-label="MCP tool inspector"
      className="flex max-h-[62vh] w-full flex-col overflow-hidden rounded-[18px] border border-[rgba(20,22,25,0.10)] bg-[rgba(255,255,255,0.95)] shadow-[0_14px_36px_rgba(20,22,25,0.14)] backdrop-blur-xl"
    >
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[rgba(20,22,25,0.10)] px-4 py-3.5">
        <span className="text-[14px] font-semibold text-[#141619]">MCP tool inspector</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close MCP sheet"
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-[rgba(20,22,25,0.10)] bg-white text-[#141619] hover:bg-[#f2f2ee]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 pt-3 pb-4">
        {/* Segmented Sub-Tab Switcher */}
        <div
          role="tablist"
          aria-label="MCP inspector sections"
          className="mb-3 grid grid-cols-3 gap-1 rounded-[12px] bg-[#f2f2ee] p-1"
        >
          {(
            [
              ['inspector', 'Tool Inspector'],
              ['gov', 'Gov APIs'],
              ['connect', 'Client Setup'],
            ] as Array<[SubTab, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              role="tab"
              type="button"
              aria-selected={subTab === id}
              onClick={() => setSubTab(id)}
              className={`h-[30px] cursor-pointer rounded-[8px] text-[12px] font-medium transition-colors ${
                subTab === id
                  ? 'bg-white text-[#141619] shadow-[0_2px_8px_rgba(20,22,25,0.08)]'
                  : 'text-[#434954] hover:text-[#141619]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {subTab === 'inspector' && (
          <div>
            <div className="mb-2.5 flex flex-wrap gap-2">
              <select
                aria-label="Select MCP tool"
                value={selectedTool}
                onChange={(e) => setSelectedTool(e.target.value)}
                className="font-mono-tabular h-9 min-w-[200px] flex-1 rounded-[8px] border border-[rgba(20,22,25,0.18)] bg-white px-2.5 text-[12px] text-[#141619]"
              >
                {INSPECTOR_TOOLS.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={handleRunLiveTool}
                disabled={runningTool}
                className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-[8px] bg-[#1d4ed8] px-3 text-[12.5px] font-medium text-white hover:opacity-90 disabled:opacity-60"
              >
                <Play className="h-3.5 w-3.5" />
                <span>{runningTool ? 'Running...' : 'Run live'}</span>
              </button>

              <button
                type="button"
                onClick={() => handleCopy(jsonText, 'MCP JSON copied')}
                className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-[8px] border border-[rgba(20,22,25,0.18)] bg-white px-3 text-[12.5px] font-medium text-[#141619] hover:bg-[#f2f2ee]"
              >
                <Copy className="h-3.5 w-3.5" />
                <span>Copy</span>
              </button>
            </div>

            <div className="mb-2 flex items-center justify-between text-[11.5px] text-[#6c7380]">
              <span>
                Endpoint: <code className="font-mono-tabular text-[#434954]">POST /mcp</code> ·{' '}
                {livePayload ? 'Live RPC response' : 'Current profile payload'}
              </span>
              <label className="flex cursor-pointer items-center gap-1.5 text-[#434954]">
                <input
                  type="checkbox"
                  checked={detailMode}
                  onChange={(e) => setDetailMode(e.target.checked)}
                  className="accent-[#1d4ed8]"
                />
                <span>detail=true</span>
              </label>
            </div>

            <pre
              data-testid="mcp-json-viewer"
              className="font-mono-tabular max-h-[260px] overflow-auto rounded-[12px] border border-[rgba(20,22,25,0.10)] bg-[#f2f2ee] p-3 text-[11.5px] leading-[1.5] text-[#141619]"
            >
              {jsonText}
            </pre>
          </div>
        )}

        {subTab === 'gov' && (
          <div>
            <div className="mb-3 flex items-center justify-between gap-2">
              <span className="text-[12px] text-[#434954]">
                {GOV_DATASET_CATALOG.length} registered Indian gov &amp; open sources
              </span>
              <button
                type="button"
                onClick={handleProbeProviders}
                disabled={probing}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[8px] border border-[rgba(20,22,25,0.18)] bg-white px-2.5 text-[12px] font-medium text-[#141619] hover:bg-[#f2f2ee] disabled:opacity-60"
              >
                <Activity className="h-3.5 w-3.5 text-[#1d4ed8]" />
                <span>{probing ? 'Probing...' : 'Probe live APIs'}</span>
              </button>
            </div>

            {probes && (
              <div className="mb-3 rounded-[12px] border border-[rgba(20,22,25,0.10)] bg-[#f2f2ee] p-2.5">
                <div className="mb-1.5 text-[11.5px] font-semibold text-[#141619]">
                  Live Provider Probe
                </div>
                <div className="flex flex-col gap-1.5">
                  {probes.map((p) => (
                    <div
                      key={p.provider}
                      className="flex items-center justify-between gap-2 text-[11.5px]"
                    >
                      <span className="truncate font-medium text-[#141619]">{p.provider}</span>
                      <span className="font-mono-tabular shrink-0 text-[#434954]">
                        {p.status} · {p.latency_ms} ms
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-col gap-2">
              {GOV_DATASET_CATALOG.map((entry: GovDatasetEntry) => (
                <div
                  key={entry.id}
                  className="rounded-[12px] border border-[rgba(20,22,25,0.10)] bg-white px-3 py-2.5"
                >
                  <div className="text-[12.5px] font-semibold text-[#141619]">{entry.name}</div>
                  <div className="mt-0.5 text-[11px] text-[#6c7380]">
                    {entry.ministry_or_agency} · {entry.protocol} ·{' '}
                    {entry.key_required ? `Key: ${entry.key_env}` : 'Zero-key'} · reliability:{' '}
                    {entry.reliability}
                  </div>
                  <p className="mt-1 text-[12px] leading-[1.45] text-[#434954]">{entry.notes}</p>
                </div>
              ))}
            </div>
          </div>
        )}

        {subTab === 'connect' && (
          <div className="flex flex-col gap-3">
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[12.5px] font-semibold text-[#141619]">
                  Cursor / MCP HTTP Client Config
                </span>
                <button
                  type="button"
                  onClick={() => handleCopy(cursorConfig, 'Client config copied')}
                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[8px] border border-[rgba(20,22,25,0.18)] bg-white px-2.5 text-[11.5px] font-medium text-[#141619] hover:bg-[#f2f2ee]"
                >
                  <Copy className="h-3 w-3" />
                  <span>Copy</span>
                </button>
              </div>
              <pre className="font-mono-tabular overflow-auto rounded-[12px] border border-[rgba(20,22,25,0.10)] bg-[#f2f2ee] p-3 text-[11.5px] leading-[1.5] text-[#141619]">
                {cursorConfig}
              </pre>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-[12px] border border-[rgba(20,22,25,0.10)] bg-white px-3 py-2.5">
              <div>
                <div className="text-[12.5px] font-semibold text-[#141619]">
                  Standalone Leaflet HTML Map
                </div>
                <div className="text-[11.5px] text-[#6c7380]">
                  Exports current profile ({profile.place.short_name}) via generate_maharashtra_map
                </div>
              </div>
              <button
                type="button"
                onClick={handleDownloadStandaloneMap}
                disabled={downloadingHtml}
                className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[8px] bg-[#1d4ed8] px-3 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-60"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{downloadingHtml ? 'Building...' : 'Export HTML'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
