import {
  APIProvider,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  useMap,
} from '@vis.gl/react-google-maps';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AreaProfile,
  FeaturePin,
  LayerId,
  LiveSpatialGrid,
  WmsOverlayCapability,
} from '../types/geo';
import { EXTRA_OVERLAYS, type ExtraOverlayId } from '../mcp/layerApis';
import type { GeoJsonFeatureCollection } from '../mcp/mapBuilder';
import { LAYER_META } from '../mcp/presets';
import {
  clamp01,
  latToMercatorY,
  mercatorYToLat,
  sampleLivePrecipMmPerHr,
} from '../mcp/spatialFields';
import { computeSquareBoundsFromDrag, type DrawnSquareBounds } from '../mcp/terrain3d';
import { GoogleMapFieldController } from './GoogleMapFieldOverlay';

export type BaseMapId = 'street' | 'satellite' | 'topo' | 'gray';

interface MapCanvasProps {
  profile: AreaProfile;
  baseMap: BaseMapId;
  activeExtraOverlays: Record<ExtraOverlayId, boolean>;
  wmsCapabilities: Record<string, WmsOverlayCapability>;
  overlayOpacity: number;
  enabledLayers: Record<LayerId, boolean>;
  focusedLayer: LayerId | null;
  focusedFeature: FeaturePin | null;
  showStencil: boolean;
  showSoilMoisture: boolean;
  liveSpatialGrid: LiveSpatialGrid | null;
  customGeoJson: GeoJsonFeatureCollection | null;
  drawSquareMode: boolean;
  drawnSquare: DrawnSquareBounds | null;
  onSquareChange: (sq: DrawnSquareBounds | null, completed: boolean) => void;
  onMapClick: (lat: number, lon: number) => void;
  onLiveGridChange?: (grid: LiveSpatialGrid | null) => void;
}

interface ActivePopupState {
  lat: number;
  lng: number;
  title: string;
  lines: string[];
}

const GOOGLE_MAP_TYPE_BY_BASE: Record<BaseMapId, string> = {
  street: 'roadmap',
  satellite: 'satellite',
  topo: 'terrain',
  gray: 'hybrid',
};

const CODE_BY_CATEGORY: Record<string, string> = {
  highway: 'HW',
  railway: 'RL',
  hospital: 'H+',
  substation: 'PW',
  industrial: 'IN',
  forest: 'FR',
  protected_area: 'PA',
  river: 'RV',
  reservoir: 'DM',
  lake: 'LK',
  canal: 'CN',
  coal: 'CL',
  bauxite: 'BX',
  iron_limestone: 'FE',
  aquifer: 'GW',
  cropland: 'CR',
};

const WORLD_ORIGIN_SHIFT = 20037508.342789244;

function tileToEpsg3857Bbox(x: number, y: number, zoom: number): string {
  const n = Math.pow(2, zoom);
  const res = (2 * WORLD_ORIGIN_SHIFT) / n;
  const minX = -WORLD_ORIGIN_SHIFT + x * res;
  const maxX = -WORLD_ORIGIN_SHIFT + (x + 1) * res;
  const maxY = WORLD_ORIGIN_SHIFT - y * res;
  const minY = WORLD_ORIGIN_SHIFT - (y + 1) * res;
  return `${minX},${minY},${maxX},${maxY}`;
}

function tileToEpsg4326Bbox(x: number, y: number, zoom: number, version: '1.1.1' | '1.3.0'): string {
  const n = Math.pow(2, zoom);
  const minLon = (x / n) * 360 - 180;
  const maxLon = ((x + 1) / n) * 360 - 180;
  const maxLat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  const minLat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * 180) / Math.PI;
  // WMS 1.3.0 EPSG:4326 uses lat,lon axis order; WMS 1.1.1 uses lon,lat.
  return version === '1.3.0'
    ? `${minLat},${minLon},${maxLat},${maxLon}`
    : `${minLon},${minLat},${maxLon},${maxLat}`;
}

function offsetLatLon(
  lat: number,
  lon: number,
  distKm: number,
  bearingDeg: number
): { lat: number; lng: number } {
  const rad = (bearingDeg * Math.PI) / 180;
  const dLat = (distKm * Math.cos(rad)) / 111.32;
  const dLon = (distKm * Math.sin(rad)) / (111.32 * Math.max(0.1, Math.cos((lat * Math.PI) / 180)));
  return { lat: lat + dLat, lng: lon + dLon };
}

function GoogleMapInner({
  profile,
  baseMap,
  activeExtraOverlays,
  wmsCapabilities,
  overlayOpacity,
  enabledLayers,
  focusedLayer,
  focusedFeature,
  showStencil,
  showSoilMoisture,
  liveSpatialGrid,
  customGeoJson,
  drawnSquare,
  onMapReady,
  onLiveGridChange,
}: Omit<MapCanvasProps, 'onMapClick' | 'drawSquareMode' | 'onSquareChange'> & {
  onMapReady: (map: google.maps.Map | null) => void;
}) {
  const map = useMap();
  const fieldControllerRef = useRef<GoogleMapFieldController | null>(null);
  const squareRectRef = useRef<google.maps.Rectangle | null>(null);
  const overlayTileLayersRef = useRef<google.maps.ImageMapType[]>([]);
  const overlayOpacityRef = useRef<number>(overlayOpacity);
  const lastCoordsRef = useRef<string>('');
  const [activePopup, setActivePopup] = useState<ActivePopupState | null>(null);

  useEffect(() => {
    onMapReady(map);
    return () => onMapReady(null);
  }, [map, onMapReady]);

  // Render earth-fixed drawn square rectangle on Google Map
  useEffect(() => {
    if (!map) return;
    if (!drawnSquare) {
      if (squareRectRef.current) {
        squareRectRef.current.setMap(null);
        squareRectRef.current = null;
      }
      return;
    }

    const bounds: google.maps.LatLngBoundsLiteral = {
      north: drawnSquare.north,
      south: drawnSquare.south,
      east: drawnSquare.east,
      west: drawnSquare.west,
    };

    if (!squareRectRef.current) {
      squareRectRef.current = new google.maps.Rectangle({
        map,
        bounds,
        strokeColor: '#1d4ed8',
        strokeOpacity: 0.96,
        strokeWeight: 2.5,
        fillColor: '#2563eb',
        fillOpacity: 0.14,
        clickable: false,
        zIndex: 520,
      });
    } else {
      squareRectRef.current.setBounds(bounds);
      if (squareRectRef.current.getMap() !== map) {
        squareRectRef.current.setMap(map);
      }
    }
  }, [map, drawnSquare]);

  useEffect(() => {
    return () => {
      if (squareRectRef.current) {
        squareRectRef.current.setMap(null);
        squareRectRef.current = null;
      }
    };
  }, []);

  const colorById = useMemo(
    () => Object.fromEntries(LAYER_META.map((m) => [m.id, m.color])) as Record<LayerId, string>,
    []
  );

  // Sync mapTypeId cleanly
  useEffect(() => {
    if (!map) return;
    map.setMapTypeId(GOOGLE_MAP_TYPE_BY_BASE[baseMap]);
  }, [map, baseMap]);

  // Smoothly pan camera when selected place changes
  useEffect(() => {
    if (!map) return;
    const coordSig = `${profile.place.lat.toFixed(5)},${profile.place.lon.toFixed(5)}`;
    if (lastCoordsRef.current && lastCoordsRef.current !== coordSig) {
      map.panTo({ lat: profile.place.lat, lng: profile.place.lon });
      if ((map.getZoom() ?? 12) < 11) {
        map.setZoom(12);
      }
      setActivePopup(null);
    }
    lastCoordsRef.current = coordSig;
  }, [map, profile.place.lat, profile.place.lon]);

  // Mount & update the Google Maps OverlayView dual-canvas spatial field controller
  useEffect(() => {
    if (!map) return;
    if (!fieldControllerRef.current) {
      fieldControllerRef.current = new GoogleMapFieldController(map, {
        profile,
        activeFieldLayer: focusedLayer,
        enabledLayers,
        fieldOpacity: overlayOpacity,
        showSoilMoisture,
        onLiveGridChange,
      });
    }
    return () => {
      fieldControllerRef.current?.destroy();
      fieldControllerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map]);

  useEffect(() => {
    fieldControllerRef.current?.update({
      profile,
      activeFieldLayer: focusedLayer,
      enabledLayers,
      fieldOpacity: overlayOpacity,
      showSoilMoisture,
      onLiveGridChange,
    });
  }, [profile, focusedLayer, enabledLayers, overlayOpacity, showSoilMoisture, onLiveGridChange]);

  // Sync official government WMS (ISRO Bhuvan) & Esri Relief Tile Overlays via ImageMapType
  // Uses verified GetCapabilities SRS/version (EPSG:3857 or EPSG:4326 fallback) and skips unavailable WMS layers.
  useEffect(() => {
    if (!map) return;
    map.overlayMapTypes.clear();
    const created: google.maps.ImageMapType[] = [];

    for (const spec of EXTRA_OVERLAYS) {
      if (!activeExtraOverlays[spec.id]) continue;

      const cap = spec.protocol === 'OGC WMS' ? wmsCapabilities[spec.id] : undefined;
      if (spec.protocol === 'OGC WMS' && cap && !cap.available) {
        continue;
      }

      const wmsSrs = cap?.srs ?? 'EPSG:3857';
      const wmsVersion = cap?.version ?? '1.1.1';
      const wmsLayerName = cap?.layer ?? spec.wmsLayer;

      const tileLayer = new google.maps.ImageMapType({
        name: spec.label,
        tileSize: new google.maps.Size(256, 256),
        opacity: overlayOpacityRef.current,
        getTileUrl: (coord, zoom) => {
          if (spec.protocol === 'OGC WMS' && wmsLayerName) {
            const bbox =
              wmsSrs === 'EPSG:3857'
                ? tileToEpsg3857Bbox(coord.x, coord.y, zoom)
                : tileToEpsg4326Bbox(coord.x, coord.y, zoom, wmsVersion);
            const params = new URLSearchParams({
              service: 'WMS',
              request: 'GetMap',
              layers: wmsLayerName,
              styles: '',
              format: 'image/png',
              transparent: 'true',
              version: wmsVersion,
              width: '256',
              height: '256',
              bbox,
            });
            params.set(wmsVersion === '1.3.0' ? 'crs' : 'srs', wmsSrs);
            return `${spec.url}?${params.toString()}`;
          }
          return spec.url
            .replace('{z}', String(zoom))
            .replace('{x}', String(coord.x))
            .replace('{y}', String(coord.y));
        },
      });
      created.push(tileLayer);
      map.overlayMapTypes.push(tileLayer);
    }
    overlayTileLayersRef.current = created;

    return () => {
      map.overlayMapTypes.clear();
      overlayTileLayersRef.current = [];
    };
  }, [map, activeExtraOverlays, wmsCapabilities]);

  // Update ImageMapType opacity in place without clearing or re-requesting WMS tiles
  useEffect(() => {
    overlayOpacityRef.current = overlayOpacity;
    for (const layer of overlayTileLayersRef.current) {
      layer.setOpacity(overlayOpacity);
    }
  }, [overlayOpacity]);

  // Sync custom uploaded GeoJSON (e.g. GSI Bhukosh) via native map.data layer
  useEffect(() => {
    if (!map) return;
    map.data.forEach((feature) => {
      map.data.remove(feature);
    });

    if (!customGeoJson) return;

    const added = map.data.addGeoJson(customGeoJson as unknown as object);
    map.data.setStyle({
      strokeColor: '#7c3aed',
      strokeWeight: 2,
      fillColor: '#7c3aed',
      fillOpacity: 0.16,
    });

    const clickListener = map.data.addListener(
      'click',
      (ev: google.maps.Data.MouseEvent) => {
        if (!ev.latLng) return;
        const lines: string[] = [];
        ev.feature.forEachProperty((val, key) => {
          if (lines.length < 5) {
            lines.push(`${key}: ${String(val)}`);
          }
        });
        setActivePopup({
          lat: ev.latLng.lat(),
          lng: ev.latLng.lng(),
          title: 'Uploaded GeoJSON Feature',
          lines: lines.length > 0 ? lines : ['Custom vector geometry'],
        });
      }
    );

    if (added.length > 0) {
      const bounds = new google.maps.LatLngBounds();
      let hasPts = false;
      map.data.forEach((feature) => {
        feature.getGeometry()?.forEachLatLng((ll) => {
          bounds.extend(ll);
          hasPts = true;
        });
      });
      if (hasPts) {
        map.fitBounds(bounds, 60);
      }
    }

    return () => {
      clickListener.remove();
      map.data.forEach((feature) => {
        map.data.remove(feature);
      });
    };
  }, [map, customGeoJson]);

  // Pan & open InfoWindow when user clicks a feature inside Insights
  useEffect(() => {
    if (!map || !focusedFeature) return;
    map.panTo({ lat: focusedFeature.lat, lng: focusedFeature.lon });
    if ((map.getZoom() ?? 12) < 13) {
      map.setZoom(13);
    }
    setActivePopup({
      lat: focusedFeature.lat,
      lng: focusedFeature.lon,
      title: focusedFeature.name,
      lines: [
        `${focusedFeature.category.replace('_', ' ')} · ${focusedFeature.distance_km} km away`,
      ],
    });
  }, [map, focusedFeature]);

  const effectiveField = useMemo(() => {
    if (focusedLayer) return focusedLayer;
    const enabledIds = LAYER_META.filter((m) => enabledLayers[m.id]).map((m) => m.id);
    return enabledIds.length === 1 ? enabledIds[0] : null;
  }, [focusedLayer, enabledLayers]);

  const fieldCallout = useMemo(() => {
    if (!effectiveField) return null;
    if (effectiveField === 'aqi' && profile.layers.aqi.value) {
      const v = profile.layers.aqi.value;
      return {
        title: 'AQI',
        detail: `${v.eaqi ?? 'N/A'} ${v.status_label} · PM2.5 ${v.pm2_5 ?? '—'} µg/m³`,
        color: '#dc2626',
        lines: [
          `EAQI ${v.eaqi ?? 'N/A'} (${v.status_label})`,
          `PM2.5 ${v.pm2_5 ?? 'N/A'} µg/m³ · PM10 ${v.pm10 ?? 'N/A'} µg/m³`,
          `API: ${profile.layers.aqi.provenance.source}`,
        ],
      };
    }
    if (effectiveField === 'wind' && profile.layers.wind.value) {
      const v = profile.layers.wind.value;
      const climKmh =
        v.climatology_ann_kmh ??
        (v.climatology_ann_ms != null ? Math.round(v.climatology_ann_ms * 3.6 * 10) / 10 : null);
      return {
        title: 'Wind',
        detail: `${v.speed_10m_kmh ?? '—'} km/h · Gusts ${v.gusts_10m_kmh ?? '—'} km/h`,
        color: '#0284c7',
        lines: [
          `10m: ${v.speed_10m_kmh ?? 'N/A'} km/h (gusts ${v.gusts_10m_kmh ?? 'N/A'} km/h)`,
          `80m hub: ${v.speed_80m_kmh ?? 'N/A'} km/h · 30-yr mean: ${climKmh ?? 'N/A'} km/h · Dir ${v.direction_deg ?? '—'}°`,
          `API: ${profile.layers.wind.provenance.source}`,
        ],
      };
    }
    if (effectiveField === 'rainfall' && profile.layers.rainfall.value) {
      const v = profile.layers.rainfall.value;
      const livePrecip = sampleLivePrecipMmPerHr(
        profile.place.lat,
        profile.place.lon,
        liveSpatialGrid
      );
      return {
        title: 'Rain',
        detail:
          livePrecip !== null
            ? `${v.annual_mm} mm/yr · Now ${livePrecip.toFixed(1)} mm/h`
            : `${v.annual_mm} mm/yr · ${v.monsoon_pct}% monsoon`,
        color: '#2563eb',
        lines: [
          `IMD 1971–2020 (50-yr) LPA / Normal: ${v.annual_mm} mm/yr (${v.monsoon_mm} mm Jun–Sep)`,
          livePrecip !== null
            ? `Live Open-Meteo precip: ${livePrecip.toFixed(1)} mm/h`
            : 'Live precip: unavailable',
          `API: ${profile.layers.rainfall.provenance.source}`,
        ],
      };
    }
    if (effectiveField === 'groundwater' && profile.layers.groundwater.value) {
      const v = profile.layers.groundwater.value;
      return {
        title: 'Aquifer',
        detail: `${v.aquifer} · No live telemetry`,
        color: '#0d9488',
        lines: [
          v.aquifer,
          `Agency: ${v.agency}`,
          'No live groundwater telemetry client implemented',
        ],
      };
    }
    if (effectiveField === 'minerals' && profile.layers.minerals.value) {
      const v = profile.layers.minerals.value;
      return {
        title: 'Minerals',
        detail: v.minerals.slice(0, 2).join(', '),
        color: '#b45309',
        lines: [v.belt, `Minerals: ${v.minerals.join(', ')}`],
      };
    }
    if (effectiveField === 'soil' && profile.layers.soil.value) {
      const v = profile.layers.soil.value;
      return {
        title: 'Soil',
        detail: `Clay ${v.clay_pct ?? '—'}% · pH ${v.ph ?? '—'}`,
        color: '#854d0e',
        lines: [
          v.inferred_class,
          `Clay ${v.clay_pct ?? '—'}% · pH ${v.ph ?? '—'} · Moisture (0–1 cm) ${v.moisture_m3_m3 ?? '—'} m³/m³`,
        ],
      };
    }
    if (effectiveField === 'crops' && profile.layers.crops.value) {
      const v = profile.layers.crops.value;
      return {
        title: 'Crops',
        detail: v.dominant_crops.slice(0, 2).join(', '),
        color: '#65a30d',
        lines: [v.dominant_crops.join(', '), `Zone: ${v.agro_climatic_zone}`],
      };
    }
    if (effectiveField === 'forest') {
      const v = profile.layers.forest.value;
      const count = v?.features.length ?? 0;
      const bhuvanReady =
        activeExtraOverlays.bhuvan_lulc_1516 &&
        wmsCapabilities.bhuvan_lulc_1516?.available !== false;
      return {
        title: 'Forest',
        detail:
          count > 0
            ? `${count} OSM polygons mapped`
            : bhuvanReady
              ? '0 OSM polygons · Bhuvan LULC active'
              : 'No forest data in radius',
        color: '#15803d',
        lines: [
          count > 0
            ? `${v?.protected_count ?? 0} protected, ${v?.wooded_count ?? 0} wooded/park polygons in radius`
            : 'No OSM forest/park polygons in search radius',
          bhuvanReady
            ? 'ISRO Bhuvan 1:50K LULC WMS overlay active'
            : 'Enable ISRO Bhuvan LULC WMS in Layers (if available) for 1:50K canopy tiles',
        ],
      };
    }
    return null;
  }, [effectiveField, profile, liveSpatialGrid, activeExtraOverlays, wmsCapabilities]);

  const badgePos = useMemo(
    () => offsetLatLon(profile.place.lat, profile.place.lon, 0.35, 58),
    [profile.place.lat, profile.place.lon]
  );

  const visibleMarkers = useMemo(
    () => profile.markers.filter((m) => enabledLayers[m.layer]),
    [profile.markers, enabledLayers]
  );

  const stencilPoints = useMemo(() => {
    if (!showStencil || !profile.terrain.value?.stencil) return [];
    return profile.terrain.value.stencil.filter((pt) => pt.label !== 'center');
  }, [showStencil, profile.terrain.value]);

  const elev = profile.terrain.value?.elevation_m;
  const slope = profile.terrain.value?.slope_deg;
  const rain = profile.layers.rainfall.value?.annual_mm;

  return (
    <>
      {/* Selected Target Location AdvancedMarker */}
      <AdvancedMarker
        position={{ lat: profile.place.lat, lng: profile.place.lon }}
        zIndex={600}
        title={profile.place.short_name}
        onClick={() =>
          setActivePopup({
            lat: profile.place.lat,
            lng: profile.place.lon,
            title: profile.place.short_name,
            lines: [
              `${profile.place.district} District, ${profile.place.division} Division`,
              `Elevation: ${elev ?? 'N/A'} m · Slope: ${slope ?? 'N/A'}°`,
              `Annual rain: ${rain ?? 'N/A'} mm`,
            ],
          })
        }
      >
        <div className="flex h-6 w-6 items-center justify-center rounded-full bg-[rgba(29,78,216,0.22)]">
          <div className="h-3 w-3 rounded-full border-[2.5px] border-white bg-[#1d4ed8] shadow-[0_2px_6px_rgba(20,22,25,0.28)]" />
        </div>
      </AdvancedMarker>

      {/* 5-Point DEM Elevation Stencil Markers */}
      {stencilPoints.map((pt) => (
        <AdvancedMarker
          key={pt.label}
          position={{ lat: pt.lat, lng: pt.lon }}
          zIndex={450}
          title={`DEM Stencil (${pt.label}): ${pt.elevation_m} m`}
          onClick={() =>
            setActivePopup({
              lat: pt.lat,
              lng: pt.lon,
              title: `DEM Stencil (${pt.label})`,
              lines: [`Elevation: ${pt.elevation_m} m`, 'Source: Copernicus DEM 90m'],
            })
          }
        >
          <div className="h-2.5 w-2.5 rounded-full border-[1.5px] border-[#141619] bg-white shadow-sm" />
        </AdvancedMarker>
      ))}

      {/* Contextual Focused Field Callout Badge */}
      {fieldCallout && (
        <AdvancedMarker
          position={badgePos}
          zIndex={560}
          anchorLeft="-50%"
          anchorTop="-50%"
          onClick={() =>
            setActivePopup({
              lat: badgePos.lat,
              lng: badgePos.lng,
              title: `${fieldCallout.title} Field Overlay`,
              lines: fieldCallout.lines,
            })
          }
        >
          <div
            className="inline-flex max-w-[260px] items-center gap-1.5 rounded-[10px] bg-[rgba(255,255,255,0.95)] px-2.5 py-1 text-[11.5px] leading-[1.25] whitespace-nowrap text-[#141619] shadow-[0_8px_20px_rgba(20,22,25,0.16)]"
            style={{ border: `1.5px solid ${fieldCallout.color}` }}
          >
            <span
              className="h-2 w-2 shrink-0 rounded-[2px]"
              style={{ backgroundColor: fieldCallout.color }}
            />
            <span className="truncate">
              <strong className="font-semibold">{fieldCallout.title}</strong>{' '}
              <span className="font-mono-tabular text-[10.5px] text-[#434954]">
                {fieldCallout.detail}
              </span>
            </span>
          </div>
        </AdvancedMarker>
      )}

      {/* Mapped Geospatial Category Feature Pins */}
      {visibleMarkers.map((m, idx) => {
        const color = colorById[m.layer] || '#1d4ed8';
        const code = CODE_BY_CATEGORY[m.category] || m.layer.slice(0, 2).toUpperCase();
        return (
          <AdvancedMarker
            key={`${m.layer}-${m.name}-${idx}`}
            position={{ lat: m.lat, lng: m.lon }}
            zIndex={400}
            title={m.name}
            onClick={() =>
              setActivePopup({
                lat: m.lat,
                lng: m.lon,
                title: m.name,
                lines: [`Layer: ${m.layer.replace('_', ' ')} · ${m.category.replace('_', ' ')}`],
              })
            }
          >
            <div
              className="font-mono-tabular flex h-[22px] w-[22px] items-center justify-center rounded-[6px] border-2 border-white text-[10px] font-semibold text-white shadow-[0_2px_6px_rgba(20,22,25,0.22)]"
              style={{ backgroundColor: color }}
            >
              {code}
            </div>
          </AdvancedMarker>
        );
      })}

      {/* Drawn 3D Square Footprint Dimension Tag anchored to North edge */}
      {drawnSquare && (
        <AdvancedMarker
          position={{ lat: drawnSquare.north, lng: drawnSquare.centerLon }}
          zIndex={640}
          anchorLeft="-50%"
          anchorTop="-120%"
        >
          <div className="pointer-events-none inline-flex items-center gap-1.5 rounded-[8px] border border-[#1d4ed8] bg-[#141619] px-2.5 py-1 font-mono text-[11px] font-semibold whitespace-nowrap text-white shadow-[0_6px_18px_rgba(20,22,25,0.24)]">
            <span>
              {drawnSquare.spanKm.toFixed(1)} × {drawnSquare.spanKm.toFixed(1)} km
            </span>
          </div>
        </AdvancedMarker>
      )}

      {/* Declarative InfoWindow Popup */}
      {activePopup && (
        <InfoWindow
          position={{ lat: activePopup.lat, lng: activePopup.lng }}
          onCloseClick={() => setActivePopup(null)}
          maxWidth={260}
        >
          <div className="pr-1 text-[12px] leading-[1.4] text-[#141619]">
            <div className="font-semibold">{activePopup.title}</div>
            {activePopup.lines.map((line, i) => (
              <div key={i} className="text-[11px] text-[#434954]">
                {line}
              </div>
            ))}
          </div>
        </InfoWindow>
      )}
    </>
  );
}

export function MapCanvas({
  profile,
  baseMap,
  activeExtraOverlays,
  wmsCapabilities,
  overlayOpacity,
  enabledLayers,
  focusedLayer,
  focusedFeature,
  showStencil,
  showSoilMoisture,
  liveSpatialGrid,
  customGeoJson,
  drawSquareMode,
  drawnSquare,
  onSquareChange,
  onMapClick,
  onLiveGridChange,
}: MapCanvasProps) {
  const apiKey = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '').trim();
  const mapId = (import.meta.env.VITE_GOOGLE_MAPS_MAP_ID || '').trim() || 'DEMO_MAP_ID';
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<google.maps.Map | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    anchorLat: number;
    anchorLon: number;
    latestSquare: DrawnSquareBounds | null;
  } | null>(null);

  const handleMapReady = useCallback((m: google.maps.Map | null) => {
    mapInstanceRef.current = m;
  }, []);

  const clientPointToLatLon = useCallback(
    (clientX: number, clientY: number): { lat: number; lon: number } | null => {
      const map = mapInstanceRef.current;
      const el = containerRef.current;
      if (!map || !el) return null;
      const bounds = map.getBounds();
      if (!bounds) return null;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;

      const u = clamp01((clientX - rect.left) / rect.width);
      const v = clamp01((clientY - rect.top) / rect.height);
      const ne = bounds.getNorthEast();
      const sw = bounds.getSouthWest();

      let lngSpan = ne.lng() - sw.lng();
      if (lngSpan < 0) lngSpan += 360;
      const lon = sw.lng() + u * lngSpan;

      const mercNorth = latToMercatorY(ne.lat());
      const mercSouth = latToMercatorY(sw.lat());
      const lat = mercatorYToLat(mercNorth - v * (mercNorth - mercSouth));
      return { lat, lon };
    },
    []
  );

  const handleDrawPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drawSquareMode || e.button !== 0) return;
    const pt = clientPointToLatLon(e.clientX, e.clientY);
    if (!pt) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      anchorLat: pt.lat,
      anchorLon: pt.lon,
      latestSquare: null,
    };
  };

  const handleDrawPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const distPx = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
    if (distPx < 8) return;
    const pt = clientPointToLatLon(e.clientX, e.clientY);
    if (!pt) return;
    const sq = computeSquareBoundsFromDrag(drag.anchorLat, drag.anchorLon, pt.lat, pt.lon);
    drag.latestSquare = sq;
    onSquareChange(sq, false);
  };

  const finishDraw = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragStateRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if already released
    }
    const distPx = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
    if (distPx < 10) {
      // Single click in draw mode creates a convenient 4x4 km square centered at clicked point
      const halfDegLat = 2 / 111.32;
      const halfDegLon = 2 / (111.32 * Math.max(0.2, Math.cos((drag.anchorLat * Math.PI) / 180)));
      const fallbackSq: DrawnSquareBounds = {
        south: Number((drag.anchorLat - halfDegLat).toFixed(5)),
        north: Number((drag.anchorLat + halfDegLat).toFixed(5)),
        west: Number((drag.anchorLon - halfDegLon).toFixed(5)),
        east: Number((drag.anchorLon + halfDegLon).toFixed(5)),
        centerLat: Number(drag.anchorLat.toFixed(5)),
        centerLon: Number(drag.anchorLon.toFixed(5)),
        spanKm: 4,
      };
      onSquareChange(fallbackSq, true);
      return;
    }
    const pt = clientPointToLatLon(e.clientX, e.clientY);
    const finalSq = pt
      ? computeSquareBoundsFromDrag(drag.anchorLat, drag.anchorLon, pt.lat, pt.lon)
      : drag.latestSquare;
    if (finalSq) {
      onSquareChange(finalSq, true);
    }
  };

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full"
      aria-label="Interactive Maharashtra geographical map"
      role="application"
    >
      {!apiKey ? (
        <div
          data-testid="maps-api-key-missing"
          className="flex h-full w-full items-center justify-center bg-[#f4f4f1] p-6"
        >
          <div className="max-w-md rounded-[18px] border border-[rgba(20,22,25,0.12)] bg-white p-6 text-center shadow-[0_14px_36px_rgba(20,22,25,0.10)]">
            <h2 className="text-[16px] font-semibold text-[#141619]">
              Google Maps API Key Required
            </h2>
            <p className="mt-2 text-[13px] leading-[1.5] text-[#434954]">
              Set <code className="font-mono-tabular rounded bg-[#f2f2ee] px-1.5 py-0.5 text-[#141619]">VITE_GOOGLE_MAPS_API_KEY</code> in your <code className="font-mono-tabular rounded bg-[#f2f2ee] px-1.5 py-0.5 text-[#141619]">.env</code> file (and optionally <code className="font-mono-tabular rounded bg-[#f2f2ee] px-1.5 py-0.5 text-[#141619]">VITE_GOOGLE_MAPS_MAP_ID</code>) to load the interactive Maharashtra map.
            </p>
            <p className="mt-2 text-[11.5px] text-[#6c7380]">
              The MCP endpoint (<code>/mcp</code>) and REST API (<code>/api/*</code>) remain available without a Maps key.
            </p>
          </div>
        </div>
      ) : (
        <APIProvider apiKey={apiKey} libraries={['marker']} language="en" region="IN">
          <GoogleMap
            mapId={mapId}
            internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
            renderingType="RASTER"
            defaultCenter={{ lat: profile.place.lat, lng: profile.place.lon }}
            defaultZoom={12}
            mapTypeId={GOOGLE_MAP_TYPE_BY_BASE[baseMap]}
            gestureHandling={drawSquareMode ? 'none' : 'greedy'}
            disableDefaultUI={true}
            zoomControl={!drawSquareMode}
            clickableIcons={false}
            style={{ width: '100%', height: '100%' }}
            onClick={(ev) => {
              if (drawSquareMode) return;
              if (ev.detail.latLng) {
                onMapClick(ev.detail.latLng.lat, ev.detail.latLng.lng);
              }
            }}
          >
            <GoogleMapInner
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
              drawnSquare={drawnSquare}
              onMapReady={handleMapReady}
              onLiveGridChange={onLiveGridChange}
            />
          </GoogleMap>
        </APIProvider>
      )}

      {/* Transparent pointer-capture layer when Draw Square mode is active */}
      {drawSquareMode && (
        <div
          aria-label="Draw square area on map"
          data-testid="square-draw-overlay"
          onPointerDown={handleDrawPointerDown}
          onPointerMove={handleDrawPointerMove}
          onPointerUp={finishDraw}
          onPointerCancel={finishDraw}
          className="absolute inset-0 z-[720] cursor-crosshair touch-none bg-[rgba(29,78,216,0.03)]"
        />
      )}
    </div>
  );
}
