import type { AreaProfile, LayerId, LiveSpatialGrid, SpatialGridLayer } from '../types/geo';
import {
  MAHARASHTRA_POLYGON,
  MH_FOREST_RESERVES,
  MH_MAJOR_RIVERS,
  MH_MINERAL_DEPOSITS,
  MH_WATER_BODIES,
  isPointInMaharashtra,
} from '../mcp/data/mhGeoAtlas';
import {
  AQI_COLOR_STOPS,
  CROPS_COLOR_STOPS,
  FOREST_COLOR_STOPS,
  GROUNDWATER_COLOR_STOPS,
  MINERALS_COLOR_STOPS,
  RAINFALL_COLOR_STOPS,
  SOIL_COLOR_STOPS,
  WIND_COLOR_STOPS,
  clamp01,
  extractMarchingSquaresSegments,
  interpolateColorRamp,
  latToMercatorY,
  mercatorYToLat,
  sampleAqiField,
  sampleRainfallField,
  sampleRealTerrestrialField,
  sampleWindVector,
} from '../mcp/spatialFields';

export interface GoogleFieldOverlayConfig {
  profile: AreaProfile;
  activeFieldLayer: LayerId | null;
  enabledLayers: Record<LayerId, boolean>;
  fieldOpacity: number;
  onLiveGridChange?: (grid: LiveSpatialGrid | null) => void;
}

interface WindParticle {
  x: number;
  y: number;
  px: number;
  py: number;
  age: number;
  maxAge: number;
  speedNorm: number;
}

interface RainDrop {
  x: number;
  y: number;
  len: number;
  speed: number;
  alpha: number;
}

interface RainSplash {
  x: number;
  y: number;
  age: number;
  maxAge: number;
}

interface AmbientMote {
  x: number;
  y: number;
  size: number;
  phase: number;
  speed: number;
  driftX: number;
  driftY: number;
}

interface MineralGlint {
  x: number;
  y: number;
  phase: number;
  period: number;
  size: number;
}

interface HydratedHex {
  x: number;
  y: number;
  rPx: number;
  lat: number;
  lon: number;
  t: number;
}

/**
 * google.maps.OverlayView-backed dual-canvas spatial effects engine.
 * Gives every one of the 10 Maharashtra Geo MCP layers a distinct, physics-grounded
 * cartographic field (static canvas) paired with a signature live effect (animated canvas).
 */
export class GoogleMapFieldController {
  private map: google.maps.Map;
  private overlay: google.maps.OverlayView;
  private container: HTMLDivElement | null = null;
  private fieldCanvas: HTMLCanvasElement | null = null;
  private animCanvas: HTMLCanvasElement | null = null;
  private fieldCtx: CanvasRenderingContext2D | null = null;
  private animCtx: CanvasRenderingContext2D | null = null;
  private config: GoogleFieldOverlayConfig;

  private windParticles: WindParticle[] = [];
  private rainDrops: RainDrop[] = [];
  private rainSplashes: RainSplash[] = [];
  private aqiMotes: AmbientMote[] = [];
  private forestMotes: AmbientMote[] = [];
  private mineralGlints: MineralGlint[] = [];
  private hydratedHexes: HydratedHex[] = [];
  private lastActiveField: LayerId | null = null;

  private rafId: number | null = null;
  private lastTime = 0;
  private startTime = performance.now();
  private width = 0;
  private height = 0;
  private viewBounds: {
    north: number;
    south: number;
    west: number;
    east: number;
    mercNorth: number;
    mercSouth: number;
  } | null = null;
  private destroyed = false;
  private listeners: google.maps.MapsEventListener[] = [];
  private liveGrid: LiveSpatialGrid | null = null;
  private liveGridCache = new Map<string, LiveSpatialGrid>();
  private activeGridFetchKey = '';
  private gridFetchAbort: AbortController | null = null;

  constructor(map: google.maps.Map, initialConfig: GoogleFieldOverlayConfig) {
    this.map = map;
    this.config = initialConfig;

    const self = this;
    class CanvasOverlayView extends google.maps.OverlayView {
      onAdd(): void {
        const div = document.createElement('div');
        div.style.position = 'absolute';
        div.style.pointerEvents = 'none';
        div.style.left = '0px';
        div.style.top = '0px';

        const fieldCanvas = document.createElement('canvas');
        fieldCanvas.style.position = 'absolute';
        fieldCanvas.style.left = '0px';
        fieldCanvas.style.top = '0px';
        fieldCanvas.style.pointerEvents = 'none';

        const animCanvas = document.createElement('canvas');
        animCanvas.style.position = 'absolute';
        animCanvas.style.left = '0px';
        animCanvas.style.top = '0px';
        animCanvas.style.pointerEvents = 'none';

        div.appendChild(fieldCanvas);
        div.appendChild(animCanvas);

        const panes = this.getPanes();
        if (panes) {
          panes.overlayLayer.appendChild(div);
        }

        self.container = div;
        self.fieldCanvas = fieldCanvas;
        self.animCanvas = animCanvas;
        self.fieldCtx = fieldCanvas.getContext('2d');
        self.animCtx = animCanvas.getContext('2d');
      }

      draw(): void {
        self.syncViewportAndRender();
      }

      onRemove(): void {
        self.stopAnimation();
        if (self.container && self.container.parentNode) {
          self.container.parentNode.removeChild(self.container);
        }
        self.container = null;
        self.fieldCanvas = null;
        self.animCanvas = null;
        self.fieldCtx = null;
        self.animCtx = null;
      }
    }

    this.overlay = new CanvasOverlayView();
    this.overlay.setMap(map);

    this.listeners.push(
      map.addListener('idle', () => this.syncViewportAndRender()),
      map.addListener('zoom_changed', () => {
        if (this.animCtx) this.animCtx.clearRect(0, 0, this.width, this.height);
      })
    );
  }

  public update(nextConfig: GoogleFieldOverlayConfig): void {
    const prevField = this.getEffectiveFieldLayer();
    this.config = nextConfig;
    const nextField = this.getEffectiveFieldLayer();

    if (prevField !== nextField && this.animCtx) {
      this.animCtx.clearRect(0, 0, this.width, this.height);
    }
    this.lastActiveField = nextField;

    this.ensureLiveSpatialGrid();
    this.renderStaticField();
    this.syncAnimationLoop();
  }

  public destroy(): void {
    this.destroyed = true;
    this.stopAnimation();
    if (this.gridFetchAbort) {
      this.gridFetchAbort.abort();
      this.gridFetchAbort = null;
    }
    for (const l of this.listeners) {
      l.remove();
    }
    this.listeners = [];
    this.overlay.setMap(null);
  }

  private getRequiredLiveGridLayer(): SpatialGridLayer | null {
    const field = this.getEffectiveFieldLayer();
    if (field === 'aqi' || field === 'wind' || field === 'rainfall' || field === 'soil') {
      return field;
    }
    if (field === null && this.config.enabledLayers.wind) {
      return 'wind';
    }
    return null;
  }

  /** Fetches a real 4x4 (16-point) batched live Open-Meteo spatial grid for the active map viewport. */
  private ensureLiveSpatialGrid(): void {
    const gridLayer = this.getRequiredLiveGridLayer();
    if (!gridLayer) {
      if (this.liveGrid !== null) {
        this.liveGrid = null;
        this.config.onLiveGridChange?.(null);
      }
      return;
    }
    if (!this.viewBounds) return;

    // Quantize viewport bounds so minor pans reuse the cached live spatial grid cleanly
    const latSpan = Math.max(0.12, this.viewBounds.north - this.viewBounds.south);
    const quant = latSpan > 2.5 ? 0.35 : latSpan > 0.8 ? 0.15 : 0.08;
    const south = Math.floor(this.viewBounds.south / quant) * quant;
    const north = Math.ceil(this.viewBounds.north / quant) * quant;
    const west = Math.floor(this.viewBounds.west / quant) * quant;
    const east = Math.ceil(this.viewBounds.east / quant) * quant;

    const key = `${gridLayer}:${south.toFixed(2)},${west.toFixed(2)},${north.toFixed(2)},${east.toFixed(2)}`;
    const cached = this.liveGridCache.get(key);
    if (cached) {
      if (this.liveGrid !== cached) {
        this.liveGrid = cached;
        this.config.onLiveGridChange?.(cached);
      }
      return;
    }
    if (this.activeGridFetchKey === key) return;

    if (this.gridFetchAbort) {
      this.gridFetchAbort.abort();
    }
    const controller = new AbortController();
    this.gridFetchAbort = controller;
    this.activeGridFetchKey = key;

    const url = `/api/spatial-grid?layer=${gridLayer}&south=${south.toFixed(3)}&west=${west.toFixed(3)}&north=${north.toFixed(3)}&east=${east.toFixed(3)}`;
    void fetch(url, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((grid: LiveSpatialGrid | null) => {
        if (this.destroyed || !grid || !Array.isArray(grid.points) || grid.points.length < 4) {
          return;
        }
        this.liveGridCache.set(key, grid);
        if (this.liveGridCache.size > 24) {
          const oldestKey = this.liveGridCache.keys().next().value;
          if (oldestKey) this.liveGridCache.delete(oldestKey);
        }
        if (this.getRequiredLiveGridLayer() === grid.layer) {
          this.liveGrid = grid;
          this.config.onLiveGridChange?.(grid);
          this.renderStaticField();
        }
      })
      .catch(() => {
        // Ignore aborts / transient network errors; site-anchored real telemetry remains active
      });
  }

  private getZoom(): number {
    return this.map.getZoom() ?? 12;
  }

  private getMapContainerSize(): { width: number; height: number } {
    const div = this.map.getDiv();
    return {
      width: Math.max(1, div.clientWidth || window.innerWidth),
      height: Math.max(1, div.clientHeight || window.innerHeight),
    };
  }

  private syncViewportAndRender(): void {
    if (this.destroyed || !this.container || !this.fieldCanvas || !this.animCanvas) return;
    const projection = this.overlay.getProjection();
    if (!projection) return;

    const { width, height } = this.getMapContainerSize();
    const topLeftLatLng = projection.fromContainerPixelToLatLng(new google.maps.Point(0, 0));
    const bottomRightLatLng = projection.fromContainerPixelToLatLng(
      new google.maps.Point(width, height)
    );
    if (!topLeftLatLng || !bottomRightLatLng) return;

    const north = topLeftLatLng.lat();
    const south = bottomRightLatLng.lat();
    const west = topLeftLatLng.lng();
    const east = bottomRightLatLng.lng();

    this.viewBounds = {
      north,
      south,
      west,
      east,
      mercNorth: latToMercatorY(north),
      mercSouth: latToMercatorY(south),
    };

    const topLeftDiv = projection.fromLatLngToDivPixel(topLeftLatLng);
    if (!topLeftDiv) return;

    this.container.style.left = `${Math.round(topLeftDiv.x)}px`;
    this.container.style.top = `${Math.round(topLeftDiv.y)}px`;
    this.container.style.width = `${width}px`;
    this.container.style.height = `${height}px`;

    const resized = this.width !== width || this.height !== height;
    this.width = width;
    this.height = height;

    for (const canvas of [this.fieldCanvas, this.animCanvas]) {
      canvas.width = width;
      canvas.height = height;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }

    if (resized || this.windParticles.length === 0) {
      this.initEffectPools();
    }

    this.ensureLiveSpatialGrid();
    this.renderStaticField();
    this.syncAnimationLoop();
  }

  /** Exact Web Mercator pixel -> (lat, lng) with zero drift across all zoom levels. */
  private containerPixelToLatLng(x: number, y: number): { lat: number; lng: number } | null {
    if (!this.viewBounds || this.width <= 0 || this.height <= 0) return null;
    const fx = x / this.width;
    const fy = y / this.height;
    const mercY =
      this.viewBounds.mercNorth + (this.viewBounds.mercSouth - this.viewBounds.mercNorth) * fy;
    return {
      lat: mercatorYToLat(mercY),
      lng: this.viewBounds.west + (this.viewBounds.east - this.viewBounds.west) * fx,
    };
  }

  /** Exact Web Mercator (lat, lng) -> container pixel with zero allocations. */
  private latLngToContainerPixel(lat: number, lng: number): { x: number; y: number } | null {
    if (!this.viewBounds || this.width <= 0 || this.height <= 0) return null;
    const lonSpan = this.viewBounds.east - this.viewBounds.west;
    const mercSpan = this.viewBounds.mercSouth - this.viewBounds.mercNorth;
    if (Math.abs(lonSpan) < 1e-9 || Math.abs(mercSpan) < 1e-9) return null;
    const x = ((lng - this.viewBounds.west) / lonSpan) * this.width;
    const y = ((latToMercatorY(lat) - this.viewBounds.mercNorth) / mercSpan) * this.height;
    return { x, y };
  }

  /**
   * Computes a clean power-of-two geographic grid step (in degrees) near targetSpacingPx
   * so geometric markings sit on immutable Earth coordinates rather than screen pixels.
   */
  private getWorldGridStepDeg(targetSpacingPx: number): number {
    if (!this.viewBounds || this.width <= 0) return 0.01;
    const degPerPx = Math.abs(this.viewBounds.east - this.viewBounds.west) / this.width;
    const idealDeg = Math.max(0.0005, degPerPx * targetSpacingPx);
    const base = 0.00125;
    const pow = Math.round(Math.log2(idealDeg / base));
    return base * Math.pow(2, Math.max(-2, Math.min(11, pow)));
  }

  /** Iterates over exact integer-snapped Earth grid points visible inside the current viewport. */
  private forEachWorldGridPoint(
    targetSpacingPx: number,
    cb: (lat: number, lon: number, x: number, y: number, ix: number, iy: number) => void
  ): void {
    if (!this.viewBounds) return;
    const stepDeg = this.getWorldGridStepDeg(targetSpacingPx);
    const minLonIdx = Math.floor(this.viewBounds.west / stepDeg) - 1;
    const maxLonIdx = Math.ceil(this.viewBounds.east / stepDeg) + 1;
    const minLatIdx = Math.floor(this.viewBounds.south / stepDeg) - 1;
    const maxLatIdx = Math.ceil(this.viewBounds.north / stepDeg) + 1;

    // Guard against extreme iterations on invalid projections
    if ((maxLonIdx - minLonIdx) * (maxLatIdx - minLatIdx) > 9000) return;

    for (let iy = minLatIdx; iy <= maxLatIdx; iy++) {
      const lat = iy * stepDeg;
      for (let ix = minLonIdx; ix <= maxLonIdx; ix++) {
        const lon = ix * stepDeg;
        const pt = this.latLngToContainerPixel(lat, lon);
        if (!pt) continue;
        if (pt.x < -40 || pt.x > this.width + 40 || pt.y < -40 || pt.y > this.height + 40) continue;
        cb(lat, lon, pt.x, pt.y, ix, iy);
      }
    }
  }

  private getEffectiveFieldLayer(): LayerId | null {
    if (this.config.activeFieldLayer) {
      return this.config.enabledLayers[this.config.activeFieldLayer]
        ? this.config.activeFieldLayer
        : null;
    }
    const enabledIds = (Object.keys(this.config.enabledLayers) as LayerId[]).filter(
      (id) => this.config.enabledLayers[id]
    );
    if (enabledIds.length === 1) return enabledIds[0];
    return null;
  }

  private shouldAnimate(): boolean {
    const field = this.getEffectiveFieldLayer();
    if (field !== null) return true; // All 10 focused overlays have bespoke live effects!
    return this.config.enabledLayers.wind; // Clean default view keeps subtle ambient wind
  }

  private syncAnimationLoop(): void {
    const needAnim = this.shouldAnimate();
    if (needAnim && this.rafId === null) {
      this.lastTime = performance.now();
      this.rafId = window.requestAnimationFrame(this.animate);
    } else if (!needAnim) {
      this.stopAnimation();
      if (this.animCtx) {
        this.animCtx.clearRect(0, 0, this.width, this.height);
      }
    }
  }

  private stopAnimation(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private initEffectPools(): void {
    const areaFactor = Math.max(0.6, (this.width * this.height) / (1440 * 900));

    // Wind gust streamlines pool
    const windCount = Math.min(260, Math.max(120, Math.round(220 * areaFactor)));
    this.windParticles = [];
    for (let i = 0; i < windCount; i++) {
      const x = Math.random() * this.width;
      const y = Math.random() * this.height;
      this.windParticles.push({
        x,
        y,
        px: x,
        py: y,
        age: Math.floor(Math.random() * 60),
        maxAge: 52 + Math.floor(Math.random() * 56),
        speedNorm: 0.4,
      });
    }

    // Monsoon raindrop streaks + splashes pool
    const rainCount = Math.min(180, Math.max(85, Math.round(145 * areaFactor)));
    this.rainDrops = [];
    for (let i = 0; i < rainCount; i++) {
      this.rainDrops.push({
        x: Math.random() * this.width,
        y: Math.random() * this.height,
        len: 12 + Math.random() * 16,
        speed: 310 + Math.random() * 190,
        alpha: 0.35 + Math.random() * 0.45,
      });
    }
    this.rainSplashes = [];
    for (let i = 0; i < 24; i++) {
      this.rainSplashes.push({
        x: Math.random() * this.width,
        y: Math.random() * this.height,
        age: Math.random() * 1.1,
        maxAge: 0.7 + Math.random() * 0.65,
      });
    }

    // AQI drifting PM2.5 particulate motes
    const aqiCount = Math.min(115, Math.max(55, Math.round(92 * areaFactor)));
    this.aqiMotes = [];
    for (let i = 0; i < aqiCount; i++) {
      this.aqiMotes.push({
        x: Math.random() * this.width,
        y: Math.random() * this.height,
        size: 1.8 + Math.random() * 3.4,
        phase: Math.random() * Math.PI * 2,
        speed: 14 + Math.random() * 18,
        driftX: (Math.random() - 0.5) * 6,
        driftY: (Math.random() - 0.5) * 6,
      });
    }

    // Forest sunlit canopy biosphere motes
    const forestCount = Math.min(95, Math.max(45, Math.round(75 * areaFactor)));
    this.forestMotes = [];
    for (let i = 0; i < forestCount; i++) {
      this.forestMotes.push({
        x: Math.random() * this.width,
        y: Math.random() * this.height,
        size: 1.8 + Math.random() * 2.8,
        phase: Math.random() * Math.PI * 2,
        speed: 0.7 + Math.random() * 1.1,
        driftX: (Math.random() - 0.5) * 14,
        driftY: -6 - Math.random() * 10,
      });
    }
  }

  private renderStaticField(): void {
    const ctx = this.fieldCtx;
    if (!ctx || this.width <= 0 || this.height <= 0 || !this.overlay.getProjection()) return;

    ctx.clearRect(0, 0, this.width, this.height);
    this.mineralGlints = [];
    this.hydratedHexes = [];

    const field = this.getEffectiveFieldLayer();
    const zoom = this.getZoom();

    if (!field) {
      if (this.config.enabledLayers.infra) {
        this.drawInfraNetwork(ctx, 0.36);
      }
      if (this.config.enabledLayers.surface_water) {
        this.drawWatershedCorridors(ctx, 0.42);
      }
      return;
    }

    switch (field) {
      case 'aqi':
        this.drawContinuousRasterField(
          ctx,
          (lat, lon) =>
            clamp01((sampleAqiField(lat, lon, this.config.profile, zoom, this.liveGrid) - 12) / 145),
          AQI_COLOR_STOPS,
          this.config.fieldOpacity * 0.64,
          [0.24, 0.46, 0.66, 0.84],
          'rgba(255,255,255,0.68)'
        );
        this.drawLiveStationReadouts(ctx, 'aqi');
        break;

      case 'wind':
        this.drawWindBackgroundAndBarbs(ctx, zoom);
        this.drawLiveStationReadouts(ctx, 'wind');
        break;

      case 'rainfall':
        this.drawContinuousRasterField(
          ctx,
          (lat, lon) =>
            isPointInMaharashtra(lat, lon)
              ? clamp01(
                  (sampleRainfallField(lat, lon, this.config.profile, zoom, this.liveGrid) - 350) /
                    3200
                )
              : null,
          RAINFALL_COLOR_STOPS,
          this.config.fieldOpacity * 0.68,
          [0.22, 0.4, 0.58, 0.76, 0.9],
          'rgba(255,255,255,0.72)',
          0,
          true
        );
        this.drawMaharashtraBoundaryOutline(ctx);
        break;

      case 'groundwater':
        this.drawContinuousRasterField(
          ctx,
          (lat, lon) =>
            sampleRealTerrestrialField('groundwater', lat, lon, this.config.profile, this.liveGrid),
          GROUNDWATER_COLOR_STOPS,
          this.config.fieldOpacity * 0.66,
          [0.34, 0.52, 0.7, 0.86],
          'rgba(15,118,110,0.58)',
          0,
          true
        );
        this.drawSubsurfaceFractureLineaments(ctx);
        this.drawMaharashtraBoundaryOutline(ctx);
        break;

      case 'minerals':
        this.drawContinuousRasterField(
          ctx,
          (lat, lon) =>
            sampleRealTerrestrialField('minerals', lat, lon, this.config.profile, this.liveGrid),
          MINERALS_COLOR_STOPS,
          this.config.fieldOpacity * 0.68,
          [0.26, 0.52, 0.76],
          'rgba(124,45,18,0.55)',
          0.14,
          true
        );
        this.drawGeologicalHachuresAndCollectGlints(ctx);
        this.drawMaharashtraBoundaryOutline(ctx);
        this.drawRealMineralDepositSites(ctx);
        break;

      case 'soil':
        this.drawSoilHexChoropleth(ctx);
        this.drawMaharashtraBoundaryOutline(ctx);
        break;

      case 'crops':
        this.drawContinuousRasterField(
          ctx,
          (lat, lon) =>
            sampleRealTerrestrialField('crops', lat, lon, this.config.profile, this.liveGrid),
          CROPS_COLOR_STOPS,
          this.config.fieldOpacity * 0.6,
          [0.36, 0.58, 0.78],
          'rgba(63,98,18,0.44)',
          0,
          true
        );
        this.drawCropTerraceContours(ctx);
        this.drawMaharashtraBoundaryOutline(ctx);
        break;

      case 'forest':
        this.drawContinuousRasterField(
          ctx,
          (lat, lon) =>
            sampleRealTerrestrialField('forest', lat, lon, this.config.profile, this.liveGrid),
          FOREST_COLOR_STOPS,
          this.config.fieldOpacity * 0.66,
          [0.32, 0.58, 0.8],
          'rgba(20,83,45,0.52)',
          0.12,
          true
        );
        this.drawForestCanopyCrowns(ctx);
        this.drawMaharashtraBoundaryOutline(ctx);
        this.drawRealForestReserves(ctx);
        break;

      case 'surface_water':
        this.drawWatershedCorridors(ctx, 0.94);
        break;

      case 'infra':
        this.drawInfraNetwork(ctx, 0.96);
        break;
    }
  }

  private drawContinuousRasterField(
    ctx: CanvasRenderingContext2D,
    sampler: (lat: number, lon: number) => number | null,
    stops: typeof AQI_COLOR_STOPS,
    alphaScale: number,
    contourLevels: number[],
    contourStroke: string,
    minVisibleT = 0,
    clipToMaharashtra = false
  ): void {
    const step = 8;
    const gw = Math.ceil(this.width / step) + 1;
    const gh = Math.ceil(this.height / step) + 1;

    const offscreen = document.createElement('canvas');
    offscreen.width = gw;
    offscreen.height = gh;
    const octx = offscreen.getContext('2d');
    if (!octx) return;

    const img = octx.createImageData(gw, gh);
    const grid = new Float32Array(gw * gh);
    const uniformAlpha = Math.round(255 * alphaScale);

    for (let gy = 0; gy < gh; gy++) {
      const py = gy * step;
      for (let gx = 0; gx < gw; gx++) {
        const px = gx * step;
        const ll = this.containerPixelToLatLng(px, py);
        const cellIdx = gy * gw + gx;
        const idx = cellIdx * 4;
        if (!ll) {
          grid[cellIdx] = Number.NaN;
          img.data[idx + 3] = 0;
          continue;
        }

        const t = sampler(ll.lat, ll.lng);
        if (t === null || !Number.isFinite(t)) {
          grid[cellIdx] = Number.NaN;
          img.data[idx + 3] = 0;
          continue;
        }

        grid[cellIdx] = t;
        const [r, g, b] = interpolateColorRamp(stops, t);
        let alpha = uniformAlpha;
        if (minVisibleT > 0) {
          const fade = clamp01((t - minVisibleT * 0.45) / (minVisibleT * 0.9));
          alpha = Math.round(uniformAlpha * fade);
        }
        img.data[idx] = r;
        img.data[idx + 1] = g;
        img.data[idx + 2] = b;
        img.data[idx + 3] = alpha;
      }
    }

    octx.putImageData(img, 0, 0);

    ctx.save();
    if (clipToMaharashtra) {
      this.clipToMaharashtra(ctx);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(offscreen, 0, 0, gw * step, gh * step);

    // Smooth interpolated Marching-Squares contours (skips NaN ocean cells cleanly!)
    if (contourLevels.length > 0) {
      ctx.strokeStyle = contourStroke;
      ctx.lineWidth = 1.25;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (const lvl of contourLevels) {
        const segments = extractMarchingSquaresSegments(grid, gw, gh, lvl, step);
        for (const seg of segments) {
          ctx.moveTo(seg.x1, seg.y1);
          ctx.lineTo(seg.x2, seg.y2);
        }
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Traces MAHARASHTRA_POLYGON onto ctx and applies it as an exact canvas clip region. */
  private clipToMaharashtra(ctx: CanvasRenderingContext2D): void {
    if (MAHARASHTRA_POLYGON.length < 3) return;
    ctx.beginPath();
    let started = false;
    for (const [lon, lat] of MAHARASHTRA_POLYGON) {
      const pt = this.latLngToContainerPixel(lat, lon);
      if (!pt) continue;
      if (!started) {
        ctx.moveTo(pt.x, pt.y);
        started = true;
      } else {
        ctx.lineTo(pt.x, pt.y);
      }
    }
    if (started) {
      ctx.closePath();
      ctx.clip();
    }
  }

  /** Subtle hairline Maharashtra state & coastline boundary so clipped terrestrial layers read crisply. */
  private drawMaharashtraBoundaryOutline(ctx: CanvasRenderingContext2D): void {
    if (MAHARASHTRA_POLYGON.length < 3) return;
    ctx.save();
    ctx.beginPath();
    let started = false;
    for (const [lon, lat] of MAHARASHTRA_POLYGON) {
      const pt = this.latLngToContainerPixel(lat, lon);
      if (!pt) continue;
      if (!started) {
        ctx.moveTo(pt.x, pt.y);
        started = true;
      } else {
        ctx.lineTo(pt.x, pt.y);
      }
    }
    if (started) {
      ctx.closePath();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.strokeStyle = 'rgba(15, 23, 42, 0.36)';
      ctx.lineWidth = 1.3;
      ctx.setLineDash([5, 4]);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Helper for crisp cartographic pill badges with screen-space collision avoidance. */
  private drawCartographicBadge(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    text: string,
    accentColor: string,
    placedBoxes: Array<{ x1: number; y1: number; x2: number; y2: number }>
  ): boolean {
    ctx.font = '600 10.5px Inter, system-ui, -apple-system, sans-serif';
    const textW = ctx.measureText(text).width;
    const padX = 7;
    const h = 20;
    const w = textW + padX * 2 + 9;
    const bx = Math.round(x + 10);
    const by = Math.round(y - h / 2);

    if (bx < 8 || bx + w > this.width - 8 || by < 64 || by + h > this.height - 74) {
      return false;
    }
    const box = { x1: bx - 4, y1: by - 4, x2: bx + w + 4, y2: by + h + 4 };
    for (const other of placedBoxes) {
      if (!(box.x2 < other.x1 || box.x1 > other.x2 || box.y2 < other.y1 || box.y1 > other.y2)) {
        return false;
      }
    }
    placedBoxes.push(box);

    // Rounded badge pill
    const r = 6;
    ctx.beginPath();
    ctx.moveTo(bx + r, by);
    ctx.lineTo(bx + w - r, by);
    ctx.quadraticCurveTo(bx + w, by, bx + w, by + r);
    ctx.lineTo(bx + w, by + h - r);
    ctx.quadraticCurveTo(bx + w, by + h, bx + w - r, by + h);
    ctx.lineTo(bx + r, by + h);
    ctx.quadraticCurveTo(bx, by + h, bx, by + h - r);
    ctx.lineTo(bx, by + r);
    ctx.quadraticCurveTo(bx, by, bx + r, by);
    ctx.closePath();

    ctx.fillStyle = 'rgba(255, 255, 255, 0.93)';
    ctx.fill();
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Accent dot
    ctx.fillStyle = accentColor;
    ctx.beginPath();
    ctx.arc(bx + 8, by + h / 2, 3, 0, Math.PI * 2);
    ctx.fill();

    // Crisp label text
    ctx.fillStyle = '#0f172a';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, bx + 15, by + h / 2 + 0.5);
    return true;
  }

  /** Renders real live 16-point Open-Meteo station measurements directly on the map for AQI & Wind. */
  private drawLiveStationReadouts(ctx: CanvasRenderingContext2D, mode: 'aqi' | 'wind'): void {
    const grid = this.liveGrid;
    if (!grid || grid.layer !== mode || !grid.live) return;

    ctx.save();
    const placed: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    for (const pt of grid.points) {
      const px = this.latLngToContainerPixel(pt.lat, pt.lon);
      if (!px) continue;
      if (px.x < 40 || px.x > this.width - 110 || px.y < 76 || px.y > this.height - 90) continue;

      let label = '';
      let color = '#0284c7';
      if (mode === 'aqi' && pt.eaqi !== null && pt.eaqi !== undefined) {
        label = `EAQI ${Math.round(pt.eaqi)}`;
        const [r, g, b] = interpolateColorRamp(AQI_COLOR_STOPS, clamp01((pt.eaqi - 12) / 145));
        color = `rgb(${r},${g},${b})`;
      } else if (mode === 'wind' && pt.wind_speed_kmh !== null && pt.wind_speed_kmh !== undefined) {
        label = `${Math.round(pt.wind_speed_kmh)} km/h`;
        const [r, g, b] = interpolateColorRamp(WIND_COLOR_STOPS, clamp01(pt.wind_speed_kmh / 36));
        color = `rgb(${r},${g},${b})`;
      }
      if (!label) continue;

      // Tiny live station dot
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(px.x, px.y, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(px.x, px.y, 2.3, 0, Math.PI * 2);
      ctx.fill();

      this.drawCartographicBadge(ctx, px.x, px.y, label, color, placed);
    }
    ctx.restore();
  }

  /** Plots real georeferenced DGM Maharashtra / IBM / GSI mineral deposits with commodity badges & glints. */
  private drawRealMineralDepositSites(ctx: CanvasRenderingContext2D): void {
    const COMMODITY_COLOR: Record<string, string> = {
      Coal: '#1e293b',
      'Iron Ore': '#b91c1c',
      Manganese: '#7e22ce',
      Bauxite: '#c2410c',
      Limestone: '#0f766e',
      Dolomite: '#0f766e',
      'Silica Sand': '#b45309',
      Chromite: '#9a3412',
      Kyanite: '#92400e',
      Copper: '#b45309',
      Zeolite: '#64748b',
    };

    ctx.save();
    const placed: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    for (let i = 0; i < MH_MINERAL_DEPOSITS.length; i++) {
      const dep = MH_MINERAL_DEPOSITS[i];
      const pt = this.latLngToContainerPixel(dep.lat, dep.lon);
      if (!pt) continue;
      if (pt.x < -30 || pt.x > this.width + 30 || pt.y < -30 || pt.y > this.height + 30) continue;

      const color = COMMODITY_COLOR[dep.commodity] ?? '#9a3412';

      // Real-scale deposit footprint boundary ring (clipped strictly inside Maharashtra land)
      const cosLat = Math.max(0.1, Math.cos((dep.lat * Math.PI) / 180));
      const edgePt = this.latLngToContainerPixel(
        dep.lat,
        dep.lon + dep.radiusKm / (111.32 * cosLat)
      );
      if (edgePt) {
        const rPx = Math.abs(edgePt.x - pt.x);
        if (rPx >= 12 && rPx <= 260) {
          ctx.save();
          this.clipToMaharashtra(ctx);
          ctx.strokeStyle = `${color}55`;
          ctx.lineWidth = 1.25;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, rPx, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }

      // Crisp diamond ore marker
      const sz = dep.tier === 'major' ? 6.5 : 5;
      ctx.beginPath();
      ctx.moveTo(pt.x, pt.y - sz);
      ctx.lineTo(pt.x + sz, pt.y);
      ctx.lineTo(pt.x, pt.y + sz);
      ctx.lineTo(pt.x - sz, pt.y);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.8;
      ctx.stroke();

      // Crystalline glint right on real deposit center
      if (this.mineralGlints.length < 48) {
        this.mineralGlints.push({
          x: pt.x,
          y: pt.y,
          phase: (i * 0.9) % (Math.PI * 2),
          period: 2.1 + (i % 4) * 0.45,
          size: dep.tier === 'major' ? 10 : 7,
        });
      }

      const shortSite = dep.name.split('–')[0].split(' ')[0];
      this.drawCartographicBadge(ctx, pt.x, pt.y, `${dep.commodity} · ${shortSite}`, color, placed);
    }
    ctx.restore();
  }

  /** Plots real Maharashtra Tiger Reserves, National Parks, and Sanctuaries cleanly on Forest overlay. */
  private drawRealForestReserves(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    const placed: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    for (const fr of MH_FOREST_RESERVES) {
      const pt = this.latLngToContainerPixel(fr.lat, fr.lon);
      if (!pt) continue;
      if (pt.x < -20 || pt.x > this.width + 20 || pt.y < -20 || pt.y > this.height + 20) continue;

      const color = fr.kind === 'Tiger Reserve' ? '#14532d' : '#15803d';
      ctx.fillStyle = color;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      const shortName = fr.name
        .replace(' Tiger Reserve', ' TR')
        .replace(' Wildlife Sanctuary', ' WLS')
        .replace(' National Park', ' NP')
        .replace(' Reserve Forest', ' RF')
        .replace(' Eco-Sensitive Forest', '');
      this.drawCartographicBadge(ctx, pt.x, pt.y, shortName, color, placed);
    }
    ctx.restore();
  }

  private drawWindBackgroundAndBarbs(ctx: CanvasRenderingContext2D, zoom: number): void {
    this.drawContinuousRasterField(
      ctx,
      (lat, lon) =>
        clamp01(sampleWindVector(lat, lon, this.config.profile, 0, zoom, this.liveGrid).speedKmh / 36),
      WIND_COLOR_STOPS,
      this.config.fieldOpacity * 0.34,
      [0.35, 0.65],
      'rgba(255,255,255,0.42)'
    );

    // Meteorological Beaufort-style feathered wind barbs anchored to fixed Earth stations
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    this.forEachWorldGridPoint(96, (lat, lon, x, y) => {
      const v = sampleWindVector(lat, lon, this.config.profile, 0, zoom, this.liveGrid);
      const angle = Math.atan2(v.vy, v.vx);
      const [r, g, b] = interpolateColorRamp(WIND_COLOR_STOPS, clamp01(v.speedKmh / 36));

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.strokeStyle = `rgba(${r},${g},${b},0.62)`;
      ctx.lineWidth = 1.5;

      // Main shaft + arrowhead
      ctx.beginPath();
      ctx.moveTo(-11, 0);
      ctx.lineTo(10, 0);
      ctx.moveTo(5, -3.5);
      ctx.lineTo(10, 0);
      ctx.lineTo(5, 3.5);

      // Tail feathers scaled by speed
      const feathers = v.speedKmh > 24 ? 3 : v.speedKmh > 12 ? 2 : 1;
      for (let f = 0; f < feathers; f++) {
        const fx = -11 + f * 3.5;
        ctx.moveTo(fx, 0);
        ctx.lineTo(fx - 2.5, -5.5);
      }
      ctx.stroke();
      ctx.restore();
    });
    ctx.restore();
  }

  private drawSubsurfaceFractureLineaments(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.strokeStyle = 'rgba(13, 148, 136, 0.28)';
    ctx.lineWidth = 1.15;
    ctx.setLineDash([7, 5]);
    this.forEachWorldGridPoint(44, (lat, lon, x, y) => {
      const v = sampleRealTerrestrialField('groundwater', lat, lon, this.config.profile, this.liveGrid);
      if (v !== null && v > 0.56) {
        ctx.beginPath();
        ctx.moveTo(x - 16, y - 9);
        ctx.lineTo(x + 16, y + 9);
        ctx.stroke();
      }
    });
    ctx.restore();
  }

  private drawGeologicalHachuresAndCollectGlints(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.strokeStyle = 'rgba(124, 45, 18, 0.30)';
    ctx.lineWidth = 1.15;
    this.forEachWorldGridPoint(26, (lat, lon, x, y, ix, iy) => {
      const v = sampleRealTerrestrialField('minerals', lat, lon, this.config.profile, this.liveGrid);
      if (v !== null && v > 0.42) {
        ctx.beginPath();
        ctx.moveTo(x - 6, y + 6);
        ctx.lineTo(x + 6, y - 6);
        if (v > 0.7) {
          ctx.moveTo(x - 4, y - 4);
          ctx.lineTo(x + 4, y + 4);
        }
        ctx.stroke();

        const earthHash = Math.abs((ix * 73856093) ^ (iy * 19349663)) % 9;
        if (v > 0.72 && earthHash === 0 && this.mineralGlints.length < 36) {
          this.mineralGlints.push({
            x,
            y,
            phase: ((ix * 0.7 + iy * 1.1) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2),
            period: 2.2 + (Math.abs(ix + iy) % 5) * 0.42,
            size: 5 + (v - 0.7) * 12,
          });
        }
      }
    });

    // Also place crystalline glints on mapped local mineral pins
    for (const m of this.config.profile.markers) {
      if (m.layer === 'minerals') {
        const pt = this.latLngToContainerPixel(m.lat, m.lon);
        if (pt) {
          this.mineralGlints.push({
            x: pt.x,
            y: pt.y,
            phase: 0,
            period: 1.9,
            size: 11,
          });
        }
      }
    }
    ctx.restore();
  }

  private drawSoilHexChoropleth(ctx: CanvasRenderingContext2D): void {
    if (!this.viewBounds || this.width <= 0) return;
    const moisture = this.config.profile.layers.soil.value?.moisture_m3_m3 ?? 0.25;

    // Earth-fixed Mercator axial hex grid snapped to power-of-two geographic LOD (strictly land-clipped)
    const rDeg = this.getWorldGridStepDeg(26);
    const radPerDeg = Math.PI / 180;
    const rMerc = rDeg * radPerDeg;
    const dxDeg = rDeg * 1.5;
    const dyMerc = rMerc * Math.sqrt(3);

    const minCol = Math.floor(this.viewBounds.west / dxDeg) - 1;
    const maxCol = Math.ceil(this.viewBounds.east / dxDeg) + 1;
    const minRow = Math.floor(this.viewBounds.mercSouth / dyMerc) - 1;
    const maxRow = Math.ceil(this.viewBounds.mercNorth / dyMerc) + 1;
    if ((maxCol - minCol) * (maxRow - minRow) > 4500) return;

    const pxPerDeg = this.width / Math.max(1e-9, this.viewBounds.east - this.viewBounds.west);
    const rPx = Math.max(8, rDeg * pxPerDeg);

    ctx.save();
    this.clipToMaharashtra(ctx);
    for (let col = minCol; col <= maxCol; col++) {
      const lon = col * dxDeg;
      const yOffset = ((col % 2) + 2) % 2 === 0 ? 0 : dyMerc * 0.5;
      for (let row = minRow; row <= maxRow; row++) {
        const mercY = row * dyMerc + yOffset;
        const lat = mercatorYToLat(mercY);
        const pt = this.latLngToContainerPixel(lat, lon);
        if (!pt) continue;
        if (pt.x < -rPx || pt.x > this.width + rPx || pt.y < -rPx || pt.y > this.height + rPx) {
          continue;
        }

        const t = sampleRealTerrestrialField('soil', lat, lon, this.config.profile, this.liveGrid);
        if (t === null) continue; // Strict Maharashtra land mask — zero Arabian Sea hexes!

        const [r, g, b] = interpolateColorRamp(SOIL_COLOR_STOPS, t);

        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i;
          const vx = pt.x + (rPx - 1.2) * Math.cos(a);
          const vy = pt.y + (rPx - 1.2) * Math.sin(a);
          if (i === 0) ctx.moveTo(vx, vy);
          else ctx.lineTo(vx, vy);
        }
        ctx.closePath();
        ctx.fillStyle = `rgba(${r},${g},${b},${(this.config.fieldOpacity * 0.56).toFixed(2)})`;
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.42)';
        ctx.lineWidth = 0.9;
        ctx.stroke();

        // Micro pedological texture inside each hex (sand stipple vs clay vertisol grain)
        if (rPx >= 14) {
          if (t > 0.62) {
            ctx.strokeStyle = 'rgba(255,255,255,0.22)';
            ctx.lineWidth = 0.8;
            ctx.beginPath();
            ctx.moveTo(pt.x - 5, pt.y - 2.5);
            ctx.lineTo(pt.x + 1.5, pt.y + 3.5);
            ctx.lineTo(pt.x + 6, pt.y - 1.5);
            ctx.stroke();
          } else {
            ctx.fillStyle = 'rgba(255,255,255,0.38)';
            ctx.beginPath();
            ctx.arc(pt.x - 3.5, pt.y - 2, 1.2, 0, Math.PI * 2);
            ctx.arc(pt.x + 3.5, pt.y + 2.5, 1.2, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        if (t > 0.48 && moisture > 0.14 && this.hydratedHexes.length < 220) {
          this.hydratedHexes.push({ x: pt.x, y: pt.y, rPx: rPx - 1.4, lat, lon, t });
        }
      }
    }
    ctx.restore();
  }

  private drawCropTerraceContours(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.strokeStyle = 'rgba(63, 98, 18, 0.30)';
    ctx.lineWidth = 1.25;
    ctx.lineCap = 'round';
    this.forEachWorldGridPoint(30, (lat, lon, x, y) => {
      const v = sampleRealTerrestrialField('crops', lat, lon, this.config.profile, this.liveGrid);
      if (v !== null && v > 0.48) {
        ctx.beginPath();
        ctx.moveTo(x - 11, y - 3);
        ctx.quadraticCurveTo(x, y - 7, x + 11, y - 1);
        ctx.moveTo(x - 11, y + 4);
        ctx.quadraticCurveTo(x, y, x + 11, y + 6);
        ctx.stroke();
      }
    });
    ctx.restore();
  }

  private drawForestCanopyCrowns(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    this.forEachWorldGridPoint(36, (lat, lon, x, y, ix, iy) => {
      const v = sampleRealTerrestrialField('forest', lat, lon, this.config.profile, this.liveGrid);
      if (v !== null && v > 0.5) {
        const jitterX = ((((ix * 13 + iy * 7) % 11) + 11) % 11) - 5;
        const jitterY = ((((ix * 5 + iy * 17) % 11) + 11) % 11) - 5;
        const radius = 5 + (v - 0.5) * 18;
        ctx.fillStyle = `rgba(21, 128, 61, ${(0.18 + (v - 0.5) * 0.38).toFixed(2)})`;
        ctx.strokeStyle = 'rgba(20, 83, 45, 0.36)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(x + jitterX, y + jitterY, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    });
    ctx.restore();
  }

  private drawWatershedCorridors(ctx: CanvasRenderingContext2D, intensity: number): void {
    const center = this.latLngToContainerPixel(
      this.config.profile.place.lat,
      this.config.profile.place.lon
    );
    const waterMarkers = this.config.profile.markers.filter((m) => m.layer === 'surface_water');

    ctx.save();

    // 1. Real Major Maharashtra River Polylines (Godavari, Bhima, Krishna, Tapi, Wardha, Wainganga)
    if (intensity > 0.7) {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const river of MH_MAJOR_RIVERS) {
        const pts = river.coords
          .map(([lat, lon]) => this.latLngToContainerPixel(lat, lon))
          .filter((p): p is { x: number; y: number } => p !== null);
        if (pts.length < 2) continue;

        ctx.strokeStyle = `rgba(56, 189, 248, ${(0.34 * intensity).toFixed(2)})`;
        ctx.lineWidth = 7;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();

        ctx.strokeStyle = `rgba(3, 105, 161, ${(0.82 * intensity).toFixed(2)})`;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();
      }

      // 2. Real Major WRD Maharashtra Reservoirs & Dams
      const placed: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
      for (const wb of MH_WATER_BODIES) {
        const pt = this.latLngToContainerPixel(wb.lat, wb.lon);
        if (!pt) continue;
        if (pt.x < -30 || pt.x > this.width + 30 || pt.y < -30 || pt.y > this.height + 30) continue;

        const grad = ctx.createRadialGradient(pt.x, pt.y, 3, pt.x, pt.y, 44);
        grad.addColorStop(0, 'rgba(2, 132, 199, 0.42)');
        grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 44, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#0369a1';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        const shortName = wb.name.split(' (')[0];
        this.drawCartographicBadge(ctx, pt.x, pt.y, shortName, '#0284c7', placed);
      }
    }

    // 3. Live OSM mapped surface water features near the active target site
    if (center) {
      for (const m of waterMarkers) {
        const pt = this.latLngToContainerPixel(m.lat, m.lon);
        if (!pt) continue;

        const grad = ctx.createRadialGradient(pt.x, pt.y, 4, pt.x, pt.y, 82);
        grad.addColorStop(0, `rgba(2, 132, 199, ${(0.38 * intensity).toFixed(2)})`);
        grad.addColorStop(0.5, `rgba(56, 189, 248, ${(0.18 * intensity).toFixed(2)})`);
        grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 82, 0, Math.PI * 2);
        ctx.fill();

        const mx = (center.x + pt.x) * 0.5 + (pt.y - center.y) * 0.14;
        const my = (center.y + pt.y) * 0.5 - (pt.x - center.x) * 0.14;

        ctx.strokeStyle = `rgba(56, 189, 248, ${(0.28 * intensity).toFixed(2)})`;
        ctx.lineWidth = 8;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(center.x, center.y);
        ctx.quadraticCurveTo(mx, my, pt.x, pt.y);
        ctx.stroke();

        ctx.strokeStyle = `rgba(3, 105, 161, ${(0.72 * intensity).toFixed(2)})`;
        ctx.lineWidth = 2.2;
        ctx.setLineDash([7, 5]);
        ctx.beginPath();
        ctx.moveTo(center.x, center.y);
        ctx.quadraticCurveTo(mx, my, pt.x, pt.y);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private drawInfraNetwork(ctx: CanvasRenderingContext2D, intensity: number): void {
    const center = this.latLngToContainerPixel(
      this.config.profile.place.lat,
      this.config.profile.place.lon
    );
    if (!center) return;
    const infraMarkers = this.config.profile.markers.filter((m) => m.layer === 'infra');

    ctx.save();
    // Calibrated geographic proximity range rings (1 km, 2 km, 4 km) locked to real earth scale
    if (intensity > 0.7) {
      ctx.strokeStyle = 'rgba(79, 70, 229, 0.24)';
      ctx.lineWidth = 1.1;
      ctx.setLineDash([3, 6]);
      const cosLat = Math.max(0.1, Math.cos((this.config.profile.place.lat * Math.PI) / 180));
      for (const km of [1, 2, 4]) {
        const edgePt = this.latLngToContainerPixel(
          this.config.profile.place.lat,
          this.config.profile.place.lon + km / (111.32 * cosLat)
        );
        if (!edgePt) continue;
        const rPx = Math.abs(edgePt.x - center.x);
        if (rPx < 6 || rPx > Math.max(this.width, this.height) * 1.5) continue;
        ctx.beginPath();
        ctx.arc(center.x, center.y, rPx, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    for (const m of infraMarkers) {
      const pt = this.latLngToContainerPixel(m.lat, m.lon);
      if (!pt) continue;
      const mx = (center.x + pt.x) * 0.5 - (pt.y - center.y) * 0.12;
      const my = (center.y + pt.y) * 0.5 + (pt.x - center.x) * 0.12;

      ctx.strokeStyle = `rgba(79, 70, 229, ${(0.20 * intensity).toFixed(2)})`;
      ctx.lineWidth = 8;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(center.x, center.y);
      ctx.quadraticCurveTo(mx, my, pt.x, pt.y);
      ctx.stroke();

      ctx.strokeStyle = `rgba(67, 56, 202, ${(0.78 * intensity).toFixed(2)})`;
      ctx.lineWidth = 1.85;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(center.x, center.y);
      ctx.quadraticCurveTo(mx, my, pt.x, pt.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  // =========================================================================
  // SIGNATURE LIVE ANIMATED SPECIAL EFFECTS (PER OVERLAY)
  // =========================================================================

  private animate = (now: number): void => {
    if (this.destroyed) return;
    if (document.body.dataset.terrain3dOpen === 'true') {
      window.setTimeout(() => {
        if (!this.destroyed) {
          this.rafId = window.requestAnimationFrame(this.animate);
        }
      }, 280);
      return;
    }
    const ctx = this.animCtx;
    if (!ctx || !this.overlay.getProjection()) {
      this.rafId = window.requestAnimationFrame(this.animate);
      return;
    }

    const elapsed = now - this.lastTime;
    if (elapsed < 33) {
      this.rafId = window.requestAnimationFrame(this.animate);
      return;
    }

    const dt = Math.min(0.06, Math.max(0.016, elapsed / 1000));
    this.lastTime = now;
    const timeSec = (now - this.startTime) / 1000;
    const field = this.getEffectiveFieldLayer();
    const zoom = this.getZoom();

    if (field === 'wind' || (field === null && this.config.enabledLayers.wind)) {
      this.animateWindStreamlines(ctx, dt, timeSec, zoom, field === 'wind');
    } else if (field === 'aqi') {
      this.animateAqiParticulates(ctx, dt, timeSec, zoom);
    } else if (field === 'rainfall') {
      this.animateMonsoonRadarAndRain(ctx, dt, timeSec);
    } else if (field === 'groundwater') {
      this.animateAquiferSonar(ctx, timeSec);
    } else if (field === 'minerals') {
      this.animateMineralGlintsAndScan(ctx, timeSec);
    } else if (field === 'soil') {
      this.animateSoilCapillaryWave(ctx, timeSec);
    } else if (field === 'crops') {
      this.animateHarvestBreezeWave(ctx, timeSec);
    } else if (field === 'forest') {
      this.animateForestBiosphereMotes(ctx, dt, timeSec);
    } else if (field === 'surface_water') {
      this.animateWatershedFlowAndRipples(ctx, timeSec);
    } else if (field === 'infra') {
      this.animateInfraTelemetryPulses(ctx, timeSec);
    }

    this.rafId = window.requestAnimationFrame(this.animate);
  };

  /** 1. WIND: Aerodynamic luminous ribbon gust wakes with bright leading head sparkles */
  private animateWindStreamlines(
    ctx: CanvasRenderingContext2D,
    dt: number,
    timeSec: number,
    zoom: number,
    isSoloWind: boolean
  ): void {
    ctx.save();
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = isSoloWind ? 'rgba(0, 0, 0, 0.90)' : 'rgba(0, 0, 0, 0.84)';
    ctx.fillRect(0, 0, this.width, this.height);
    ctx.restore();

    ctx.save();
    ctx.lineCap = 'round';
    const activeCount = isSoloWind
      ? this.windParticles.length
      : Math.floor(this.windParticles.length * 0.48);

    for (let i = 0; i < activeCount; i++) {
      const p = this.windParticles[i];
      p.px = p.x;
      p.py = p.y;

      const ll = this.containerPixelToLatLng(p.x, p.y);
      if (!ll) continue;
      const vec = sampleWindVector(ll.lat, ll.lng, this.config.profile, timeSec, zoom, this.liveGrid);

      const pxPerSec = 30 + vec.speedKmh * 5.6;
      const mag = Math.hypot(vec.vx, vec.vy) || 1;
      p.x += (vec.vx / mag) * pxPerSec * dt;
      p.y += (vec.vy / mag) * pxPerSec * dt;
      p.age += 1;
      p.speedNorm = clamp01(vec.speedKmh / 34);

      const outOfBounds =
        p.x < -12 || p.x > this.width + 12 || p.y < -12 || p.y > this.height + 12;
      if (outOfBounds || p.age > p.maxAge) {
        p.x = Math.random() * this.width;
        p.y = Math.random() * this.height;
        p.px = p.x;
        p.py = p.y;
        p.age = 0;
        continue;
      }

      const lifeAlpha = Math.sin((p.age / p.maxAge) * Math.PI);
      const [r, g, b] = interpolateColorRamp(WIND_COLOR_STOPS, p.speedNorm);
      const boost = vec.gustFactor > 0.62 ? 1.4 : 1.0;
      const alpha = (isSoloWind ? 0.88 : 0.46) * lifeAlpha * boost;

      ctx.strokeStyle = `rgba(${r},${g},${b},${Math.min(0.96, alpha).toFixed(2)})`;
      ctx.lineWidth = (isSoloWind ? 2.2 : 1.45) + vec.gustFactor * (isSoloWind ? 1.5 : 0.6);
      ctx.beginPath();
      ctx.moveTo(p.px, p.py);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();

      // Bright aerodynamic tip dot on gusty streamlines when soloed
      if (isSoloWind && vec.gustFactor > 0.55 && lifeAlpha > 0.4) {
        ctx.fillStyle = `rgba(255,255,255,${(lifeAlpha * 0.72).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  /** 2. AQI: Drifting wind-advected PM2.5 particulate motes + thermal emitter breathing halos */
  private animateAqiParticulates(
    ctx: CanvasRenderingContext2D,
    dt: number,
    timeSec: number,
    zoom: number
  ): void {
    ctx.clearRect(0, 0, this.width, this.height);

    const windDeg = this.config.profile.layers.wind.value?.direction_deg ?? 255;
    const travelRad = (((windDeg + 180) % 360) * Math.PI) / 180;
    const vx = Math.sin(travelRad);
    const vy = -Math.cos(travelRad);

    ctx.save();
    // Subtle breathing hotspot halos on highway/industrial emitters & fresh-air forest sinks
    for (const m of this.config.profile.markers) {
      const isEmitter =
        m.layer === 'infra' && (m.category === 'highway' || m.category === 'industrial');
      const isSink = m.layer === 'forest';
      if (!isEmitter && !isSink) continue;

      const pt = this.latLngToContainerPixel(m.lat, m.lon);
      if (!pt) continue;
      const pulse = 0.5 + 0.5 * Math.sin(timeSec * 1.9 + pt.x * 0.02);
      const r = 24 + pulse * 26;
      const grad = ctx.createRadialGradient(pt.x, pt.y, 2, pt.x, pt.y, r);
      if (isEmitter) {
        grad.addColorStop(0, `rgba(220, 38, 38, ${(0.34 * (1 - pulse * 0.35)).toFixed(2)})`);
        grad.addColorStop(1, 'rgba(249, 115, 22, 0)');
      } else {
        grad.addColorStop(0, `rgba(22, 163, 74, ${(0.30 * (1 - pulse * 0.35)).toFixed(2)})`);
        grad.addColorStop(1, 'rgba(34, 197, 94, 0)');
      }
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Drifting particulate haze motes colored by local EAQI value
    for (const mote of this.aqiMotes) {
      mote.x += (vx * mote.speed + Math.sin(timeSec + mote.phase) * 5) * dt;
      mote.y += (vy * mote.speed + Math.cos(timeSec * 0.8 + mote.phase) * 5) * dt;

      if (mote.x < -10) mote.x = this.width + 10;
      if (mote.x > this.width + 10) mote.x = -10;
      if (mote.y < -10) mote.y = this.height + 10;
      if (mote.y > this.height + 10) mote.y = -10;

      const ll = this.containerPixelToLatLng(mote.x, mote.y);
      const localAqi = ll
        ? sampleAqiField(ll.lat, ll.lng, this.config.profile, zoom, this.liveGrid)
        : (this.config.profile.layers.aqi.value?.eaqi ?? 65);
      const [r, g, b] = interpolateColorRamp(AQI_COLOR_STOPS, clamp01((localAqi - 12) / 145));
      const twinkle = 0.45 + 0.45 * Math.sin(timeSec * 2.2 + mote.phase);

      // Soft particulate halo
      ctx.fillStyle = `rgba(${r},${g},${b},${(twinkle * 0.36).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(mote.x, mote.y, mote.size * 2.4, 0, Math.PI * 2);
      ctx.fill();

      // Crisp particulate core
      ctx.fillStyle = `rgba(255,255,255,${(twinkle * 0.82).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(mote.x, mote.y, mote.size * 0.7, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /** 3. RAINFALL: Rotating Doppler weather radar sweep + wind-slanted monsoon rain + splash rings */
  private animateMonsoonRadarAndRain(
    ctx: CanvasRenderingContext2D,
    dt: number,
    timeSec: number
  ): void {
    ctx.clearRect(0, 0, this.width, this.height);

    const center = this.latLngToContainerPixel(
      this.config.profile.place.lat,
      this.config.profile.place.lon
    );

    ctx.save();
    // Rotating Doppler radar sweep wedge around target station
    if (center) {
      const radarRadius = Math.min(this.width, this.height) * 0.46;
      const sweepAngle = (timeSec * 0.85) % (Math.PI * 2);

      // Faint radar range rings
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.lineWidth = 1;
      for (const f of [0.33, 0.66, 1]) {
        ctx.beginPath();
        ctx.arc(center.x, center.y, radarRadius * f, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Glowing trailing sweep fan
      const steps = 10;
      const fanWidth = 0.68;
      for (let i = 0; i < steps; i++) {
        const a0 = sweepAngle - (fanWidth * (i + 1)) / steps;
        const a1 = sweepAngle - (fanWidth * i) / steps;
        const alpha = (1 - i / steps) * 0.22;
        ctx.fillStyle = `rgba(96, 165, 250, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(center.x, center.y);
        ctx.arc(center.x, center.y, radarRadius, a0, a1);
        ctx.closePath();
        ctx.fill();
      }

      // Leading radar beam
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(center.x, center.y);
      ctx.lineTo(
        center.x + Math.cos(sweepAngle) * radarRadius,
        center.y + Math.sin(sweepAngle) * radarRadius
      );
      ctx.stroke();
    }

    // Slanted falling monsoon rain streaks angled by live wind speed
    const windSpeed = this.config.profile.layers.wind.value?.speed_10m_kmh ?? 10;
    const slantX = Math.min(0.45, 0.14 + windSpeed * 0.012);
    ctx.lineCap = 'round';
    ctx.lineWidth = 1.35;

    for (const drop of this.rainDrops) {
      drop.x += drop.speed * slantX * dt;
      drop.y += drop.speed * dt;
      if (drop.y > this.height + 24 || drop.x > this.width + 24) {
        drop.x = Math.random() * (this.width + 120) - 80;
        drop.y = -20 - Math.random() * 40;
      }

      ctx.strokeStyle = `rgba(219, 234, 254, ${drop.alpha.toFixed(2)})`;
      ctx.beginPath();
      ctx.moveTo(drop.x, drop.y);
      ctx.lineTo(drop.x - drop.len * slantX, drop.y - drop.len);
      ctx.stroke();
    }

    // Expanding raindrop splash ripples
    for (const sp of this.rainSplashes) {
      sp.age += dt;
      if (sp.age >= sp.maxAge) {
        sp.x = Math.random() * this.width;
        sp.y = Math.random() * this.height;
        sp.age = 0;
      }
      const p = sp.age / sp.maxAge;
      const radius = 3 + p * 16;
      ctx.strokeStyle = `rgba(255, 255, 255, ${((1 - p) * 0.58).toFixed(2)})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, radius, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** 4. GROUNDWATER: Subsurface piezometric sonar rings & pulsing recharge percolation nodes */
  private animateAquiferSonar(ctx: CanvasRenderingContext2D, timeSec: number): void {
    ctx.clearRect(0, 0, this.width, this.height);

    const sources: Array<{ x: number; y: number; strong: boolean }> = [];
    const center = this.latLngToContainerPixel(
      this.config.profile.place.lat,
      this.config.profile.place.lon
    );
    if (center) sources.push({ x: center.x, y: center.y, strong: true });

    for (const m of this.config.profile.markers) {
      if (m.layer === 'groundwater' || m.layer === 'surface_water') {
        const pt = this.latLngToContainerPixel(m.lat, m.lon);
        if (pt) sources.push({ x: pt.x, y: pt.y, strong: m.layer === 'groundwater' });
      }
    }

    ctx.save();
    for (let i = 0; i < sources.length; i++) {
      const s = sources[i];
      for (let ring = 0; ring < 2; ring++) {
        const phase = (timeSec * 0.36 + i * 0.27 + ring * 0.5) % 1;
        const maxR = s.strong ? 115 : 74;
        const r = 10 + phase * maxR;
        const alpha = (1 - phase) * (s.strong ? 0.65 : 0.45);

        ctx.strokeStyle = `rgba(13, 148, 136, ${alpha.toFixed(2)})`;
        ctx.lineWidth = s.strong ? 2.1 : 1.5;
        ctx.beginPath();
        ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Soft percolation core glow
      const glow = 0.55 + 0.45 * Math.sin(timeSec * 2.4 + i);
      ctx.fillStyle = `rgba(45, 212, 191, ${(glow * 0.42).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(s.x, s.y, 10 + glow * 4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /** 5. MINERALS: Diagonal geological seismic scanline + shimmering 4-point crystalline ore glints */
  private animateMineralGlintsAndScan(ctx: CanvasRenderingContext2D, timeSec: number): void {
    ctx.clearRect(0, 0, this.width, this.height);

    ctx.save();
    // Slow NW-SE geological survey scan ribbon
    const diagLen = this.width + this.height;
    const scanPos = ((timeSec * 85) % (diagLen + 260)) - 130;
    const grad = ctx.createLinearGradient(scanPos - 70, 0, scanPos + 70, 140);
    grad.addColorStop(0, 'rgba(251, 191, 36, 0)');
    grad.addColorStop(0.5, 'rgba(254, 243, 199, 0.24)');
    grad.addColorStop(1, 'rgba(251, 191, 36, 0)');
    ctx.strokeStyle = grad;
    ctx.lineWidth = 46;
    ctx.beginPath();
    ctx.moveTo(scanPos, -40);
    ctx.lineTo(scanPos - this.height * 0.65, this.height + 40);
    ctx.stroke();

    // Crisp 4-point crystalline mineral glints along high-grade seams
    for (const g of this.mineralGlints) {
      const wave = Math.sin((timeSec / g.period) * Math.PI * 2 + g.phase);
      if (wave <= 0.15) continue;
      const intensity = (wave - 0.15) / 0.85;
      const len = g.size * (0.55 + 0.65 * intensity);

      ctx.save();
      ctx.translate(g.x, g.y);
      ctx.strokeStyle = `rgba(255, 251, 235, ${(intensity * 0.92).toFixed(2)})`;
      ctx.lineWidth = 1.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-len, 0);
      ctx.lineTo(len, 0);
      ctx.moveTo(0, -len);
      ctx.lineTo(0, len);
      ctx.stroke();

      ctx.fillStyle = `rgba(251, 191, 36, ${(intensity * 0.85).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(0, 0, 2.2 * intensity + 1, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  /** 6. SOIL: Living turquoise capillary moisture wave rippling gently across hydrated earth-locked hex cells */
  private animateSoilCapillaryWave(ctx: CanvasRenderingContext2D, timeSec: number): void {
    ctx.clearRect(0, 0, this.width, this.height);
    if (this.hydratedHexes.length === 0) return;

    ctx.save();
    for (const cell of this.hydratedHexes) {
      // Wave phase anchored to earth coordinates (lon, lat) so wave stays coherent across zooms
      const wave =
        Math.sin(cell.lon * 48 + cell.lat * 36 - timeSec * 1.9) * 0.5 + 0.5;
      if (wave < 0.42) continue;
      const strength = (wave - 0.42) / 0.58;

      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i;
        const vx = cell.x + cell.rPx * Math.cos(a);
        const vy = cell.y + cell.rPx * Math.sin(a);
        if (i === 0) ctx.moveTo(vx, vy);
        else ctx.lineTo(vx, vy);
      }
      ctx.closePath();
      ctx.strokeStyle = `rgba(56, 189, 248, ${(strength * 0.62).toFixed(2)})`;
      ctx.lineWidth = 1.7;
      ctx.stroke();

      ctx.fillStyle = `rgba(224, 242, 254, ${(strength * 0.16).toFixed(2)})`;
      ctx.fill();
    }
    ctx.restore();
  }

  /** 7. CROPS: Wind-driven sunlit golden-green harvest breeze wave sweeping over terraced fields */
  private animateHarvestBreezeWave(ctx: CanvasRenderingContext2D, timeSec: number): void {
    ctx.clearRect(0, 0, this.width, this.height);

    const windDeg = this.config.profile.layers.wind.value?.direction_deg ?? 255;
    const rad = (((windDeg + 180) % 360) * Math.PI) / 180;
    const dx = Math.sin(rad);
    const dy = -Math.cos(rad);

    ctx.save();
    // Soft rolling sunlit breeze ribbons moving across the agricultural landscape
    const bandCount = 5;
    const span = Math.hypot(this.width, this.height);
    for (let i = 0; i < bandCount; i++) {
      const progress = ((timeSec * 0.16 + i / bandCount) % 1) * 1.4 - 0.2;
      const cx = this.width * 0.5 + dx * (progress - 0.5) * span;
      const cy = this.height * 0.5 + dy * (progress - 0.5) * span;
      const perpX = -dy * span * 0.7;
      const perpY = dx * span * 0.7;

      const grad = ctx.createLinearGradient(
        cx - dx * 70,
        cy - dy * 70,
        cx + dx * 70,
        cy + dy * 70
      );
      grad.addColorStop(0, 'rgba(254, 240, 138, 0)');
      grad.addColorStop(0.5, 'rgba(254, 249, 195, 0.24)');
      grad.addColorStop(1, 'rgba(254, 240, 138, 0)');

      ctx.strokeStyle = grad;
      ctx.lineWidth = 95;
      ctx.beginPath();
      ctx.moveTo(cx - perpX, cy - perpY);
      ctx.lineTo(cx + perpX, cy + perpY);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** 8. FOREST: Drifting sunlit biosphere motes & gentle breathing oxygen auras on sanctuary pins */
  private animateForestBiosphereMotes(
    ctx: CanvasRenderingContext2D,
    dt: number,
    timeSec: number
  ): void {
    ctx.clearRect(0, 0, this.width, this.height);

    ctx.save();
    // Breathing emerald oxygen aura around forest & sanctuary markers
    for (const m of this.config.profile.markers) {
      if (m.layer !== 'forest') continue;
      const pt = this.latLngToContainerPixel(m.lat, m.lon);
      if (!pt) continue;
      const breath = 0.5 + 0.5 * Math.sin(timeSec * 1.3 + pt.x * 0.01);
      const r = 34 + breath * 26;
      const grad = ctx.createRadialGradient(pt.x, pt.y, 4, pt.x, pt.y, r);
      grad.addColorStop(0, `rgba(74, 222, 128, ${(0.32 * (1 - breath * 0.3)).toFixed(2)})`);
      grad.addColorStop(1, 'rgba(21, 128, 61, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Gently rising sunlit forest pollen/firefly motes
    for (const mote of this.forestMotes) {
      mote.x += (Math.sin(timeSec * mote.speed + mote.phase) * 14 + mote.driftX * 0.3) * dt;
      mote.y += mote.driftY * dt;
      if (mote.y < -12) {
        mote.y = this.height + 12;
        mote.x = Math.random() * this.width;
      }
      if (mote.x < -12) mote.x = this.width + 12;
      if (mote.x > this.width + 12) mote.x = -12;

      const glow = 0.4 + 0.6 * Math.sin(timeSec * 2.4 + mote.phase);
      ctx.fillStyle = `rgba(187, 247, 208, ${(glow * 0.38).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(mote.x, mote.y, mote.size * 2.4, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = `rgba(254, 249, 195, ${(glow * 0.88).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(mote.x, mote.y, mote.size * 0.72, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /** 9. SURFACE WATER: Flowing luminous water droplets along corridors + multi-ring water ripples */
  private animateWatershedFlowAndRipples(ctx: CanvasRenderingContext2D, timeSec: number): void {
    ctx.clearRect(0, 0, this.width, this.height);

    const center = this.latLngToContainerPixel(
      this.config.profile.place.lat,
      this.config.profile.place.lon
    );
    const waterMarkers = this.config.profile.markers.filter((m) => m.layer === 'surface_water');

    ctx.save();
    for (let i = 0; i < waterMarkers.length; i++) {
      const pt = this.latLngToContainerPixel(waterMarkers[i].lat, waterMarkers[i].lon);
      if (!pt) continue;

      // Multi-ring concentric water ripples around dams, reservoirs, rivers & lakes
      for (let ring = 0; ring < 2; ring++) {
        const phase = (timeSec * 0.42 + i * 0.29 + ring * 0.5) % 1;
        const radius = 12 + phase * 48;
        ctx.strokeStyle = `rgba(3, 105, 161, ${((1 - phase) * 0.68).toFixed(2)})`;
        ctx.lineWidth = 1.9;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Luminous downstream current beads gliding along curved watershed channel
      if (center) {
        const mx = (center.x + pt.x) * 0.5 + (pt.y - center.y) * 0.14;
        const my = (center.y + pt.y) * 0.5 - (pt.x - center.x) * 0.14;
        for (let b = 0; b < 3; b++) {
          const t = (timeSec * 0.38 + i * 0.17 + b / 3) % 1;
          const u = 1 - t;
          const bx = u * u * center.x + 2 * u * t * mx + t * t * pt.x;
          const by = u * u * center.y + 2 * u * t * my + t * t * pt.y;

          ctx.fillStyle = 'rgba(14, 165, 233, 0.35)';
          ctx.beginPath();
          ctx.arc(bx, by, 6, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
          ctx.beginPath();
          ctx.arc(bx, by, 2.4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    ctx.restore();
  }

  /** 10. INFRA: Traveling civic telemetry comet packets along corridors + hub radar pings */
  private animateInfraTelemetryPulses(ctx: CanvasRenderingContext2D, timeSec: number): void {
    ctx.clearRect(0, 0, this.width, this.height);

    const center = this.latLngToContainerPixel(
      this.config.profile.place.lat,
      this.config.profile.place.lon
    );
    if (!center) return;
    const infraMarkers = this.config.profile.markers.filter((m) => m.layer === 'infra');

    ctx.save();
    for (let i = 0; i < infraMarkers.length; i++) {
      const pt = this.latLngToContainerPixel(infraMarkers[i].lat, infraMarkers[i].lon);
      if (!pt) continue;
      const mx = (center.x + pt.x) * 0.5 - (pt.y - center.y) * 0.12;
      const my = (center.y + pt.y) * 0.5 + (pt.x - center.x) * 0.12;

      // Hub ping ring
      const ping = (timeSec * 0.65 + i * 0.22) % 1;
      ctx.strokeStyle = `rgba(99, 102, 241, ${((1 - ping) * 0.65).toFixed(2)})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 12 + ping * 28, 0, Math.PI * 2);
      ctx.stroke();

      // Outbound & inbound luminous telemetry comet packets
      for (let dir = 0; dir < 2; dir++) {
        const rawT = (timeSec * 0.48 + i * 0.19 + dir * 0.5) % 1;
        const t = dir === 0 ? rawT : 1 - rawT;
        const tailT = Math.max(0, Math.min(1, t + (dir === 0 ? -0.09 : 0.09)));

        const posAt = (s: number) => {
          const u = 1 - s;
          return {
            x: u * u * center.x + 2 * u * s * mx + s * s * pt.x,
            y: u * u * center.y + 2 * u * s * my + s * s * pt.y,
          };
        };

        const head = posAt(t);
        const tail = posAt(tailT);

        const grad = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
        grad.addColorStop(0, 'rgba(99, 102, 241, 0)');
        grad.addColorStop(1, 'rgba(56, 189, 248, 0.95)');

        ctx.strokeStyle = grad;
        ctx.lineWidth = 3.2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(tail.x, tail.y);
        ctx.lineTo(head.x, head.y);
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(head.x, head.y, 2.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }
}
