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
  GROUNDWATER_COLOR_STOPS,
  MINERALS_COLOR_STOPS,
  RAINFALL_COLOR_STOPS,
  SOIL_COLOR_STOPS,
  SOIL_MOISTURE_COLOR_STOPS,
  WIND_COLOR_STOPS,
  SpatialGridFetchGuard,
  clamp01,
  extractMarchingSquaresSegments,
  interpolateColorRamp,
  latToMercatorY,
  mercatorYToLat,
  normalizeEaqi,
  sampleAqiField,
  sampleRainfallField,
  sampleRealTerrestrialField,
  sampleSoilMoistureField,
  sampleWindVector,
} from '../mcp/spatialFields';

export interface GoogleFieldOverlayConfig {
  profile: AreaProfile;
  activeFieldLayer: LayerId | null;
  enabledLayers: Record<LayerId, boolean>;
  fieldOpacity: number;
  showSoilMoisture?: boolean;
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

/**
 * google.maps.OverlayView-backed dual-canvas spatial effects engine.
 * Gives every one of the 10 Maharashtra Geo MCP layers a georeferenced cartographic
 * field (static canvas) paired with live motion only for wind, AQI haze, and active rain (>0.1 mm/h).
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
  private gridFetchGuard = new SpatialGridFetchGuard(24);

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

    this.ensureLiveSpatialGrid();
    this.renderStaticField();
    this.syncAnimationLoop();
  }

  public destroy(): void {
    this.destroyed = true;
    this.stopAnimation();
    this.gridFetchGuard.destroy();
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
    const url = `/api/spatial-grid?layer=${gridLayer}&south=${south.toFixed(3)}&west=${west.toFixed(3)}&north=${north.toFixed(3)}&east=${east.toFixed(3)}`;

    void this.gridFetchGuard.request(
      key,
      async (signal) => {
        const res = await fetch(url, { signal });
        return res.ok ? ((await res.json()) as LiveSpatialGrid) : null;
      },
      (grid, fromCache) => {
        if (this.destroyed) return;
        if (fromCache) {
          if (this.liveGrid !== grid) {
            this.liveGrid = grid;
            this.config.onLiveGridChange?.(grid);
          }
          return;
        }
        if (this.getRequiredLiveGridLayer() === grid.layer) {
          this.liveGrid = grid;
          this.config.onLiveGridChange?.(grid);
          this.renderStaticField();
          this.syncAnimationLoop();
        }
      }
    );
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

  /** Returns max instantaneous Open-Meteo precipitation (mm/h) across the loaded viewport grid. */
  private getViewportMaxPrecipMmPerHr(): number {
    if (this.liveGrid?.layer !== 'rainfall' || !this.liveGrid.live) return 0;
    let maxMmHr = 0;
    for (const pt of this.liveGrid.points) {
      if (typeof pt.precip_mm_per_hr === 'number' && Number.isFinite(pt.precip_mm_per_hr)) {
        if (pt.precip_mm_per_hr > maxMmHr) maxMmHr = pt.precip_mm_per_hr;
      }
    }
    return maxMmHr;
  }

  private shouldAnimate(): boolean {
    const field = this.getEffectiveFieldLayer();
    if (field === 'wind') return true;
    if (field === 'aqi') return true;
    if (field === 'rainfall') {
      // Animate rain streaks ONLY when live viewport precipitation exceeds 0.1 mm/h; otherwise static
      return this.getViewportMaxPrecipMmPerHr() > 0.1;
    }
    if (field === null) {
      return this.config.enabledLayers.wind;
    }
    // All terrestrial/atlas/OSM vector layers render cleanly as static georeferenced overlays
    return false;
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
  }

  private renderStaticField(): void {
    const ctx = this.fieldCtx;
    if (!ctx || this.width <= 0 || this.height <= 0 || !this.overlay.getProjection()) return;

    ctx.clearRect(0, 0, this.width, this.height);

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
            normalizeEaqi(sampleAqiField(lat, lon, this.config.profile, zoom, this.liveGrid)),
          AQI_COLOR_STOPS,
          this.config.fieldOpacity * 0.64,
          [20 / 120, 40 / 120, 60 / 120, 80 / 120, 100 / 120],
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
        this.drawLiveStationReadouts(ctx, 'rainfall');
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
        this.drawGeologicalHachures(ctx);
        this.drawMaharashtraBoundaryOutline(ctx);
        this.drawRealMineralDepositSites(ctx);
        break;

      case 'soil':
        this.drawSoilHexChoropleth(ctx);
        if (this.config.showSoilMoisture) {
          this.drawSoilMoistureOverlay(ctx);
          this.drawLiveStationReadouts(ctx, 'soil');
        }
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
        // Real OSM forest/park/protected_area polygons + reserve point locations ONLY (no synthetic blobs/Ghats strip)
        this.drawRealOsmForestPolygons(ctx);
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

  /** Renders live 16-point Open-Meteo station measurements directly on the map for AQI, Wind, Rainfall (mm/h), & Soil Moisture. */
  private drawLiveStationReadouts(
    ctx: CanvasRenderingContext2D,
    mode: 'aqi' | 'wind' | 'rainfall' | 'soil'
  ): void {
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
        const [r, g, b] = interpolateColorRamp(AQI_COLOR_STOPS, normalizeEaqi(pt.eaqi));
        color = `rgb(${r},${g},${b})`;
      } else if (mode === 'wind' && pt.wind_speed_kmh !== null && pt.wind_speed_kmh !== undefined) {
        label = `${Math.round(pt.wind_speed_kmh)} km/h`;
        const [r, g, b] = interpolateColorRamp(WIND_COLOR_STOPS, clamp01(pt.wind_speed_kmh / 36));
        color = `rgb(${r},${g},${b})`;
      } else if (mode === 'rainfall' && pt.precip_mm_per_hr !== null && pt.precip_mm_per_hr !== undefined) {
        label = `Now: ${pt.precip_mm_per_hr.toFixed(1)} mm/h`;
        color = pt.precip_mm_per_hr > 0.1 ? '#1d4ed8' : '#475569';
      } else if (mode === 'soil' && pt.soil_moisture !== null && pt.soil_moisture !== undefined) {
        if (!isPointInMaharashtra(pt.lat, pt.lon)) continue;
        label = `${pt.soil_moisture.toFixed(2)} m³/m³`;
        const [r, g, b] = interpolateColorRamp(SOIL_MOISTURE_COLOR_STOPS, clamp01(pt.soil_moisture / 0.45));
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

  private drawGeologicalHachures(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.strokeStyle = 'rgba(124, 45, 18, 0.30)';
    ctx.lineWidth = 1.15;
    this.forEachWorldGridPoint(26, (lat, lon, x, y) => {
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
      }
    });
    ctx.restore();
  }

  /** Separate toggleable Open-Meteo 0–1 cm live soil moisture raster overlay (never blended into taxonomy colors). */
  private drawSoilMoistureOverlay(ctx: CanvasRenderingContext2D): void {
    this.drawContinuousRasterField(
      ctx,
      (lat, lon) => {
        const sm = sampleSoilMoistureField(lat, lon, this.config.profile, this.liveGrid);
        return sm !== null ? clamp01(sm / 0.45) : null;
      },
      SOIL_MOISTURE_COLOR_STOPS,
      this.config.fieldOpacity * 0.52,
      [0.22, 0.45, 0.68, 0.88],
      'rgba(3, 105, 161, 0.58)',
      0,
      true
    );
  }

  private drawSoilHexChoropleth(ctx: CanvasRenderingContext2D): void {
    if (!this.viewBounds || this.width <= 0) return;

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

        const t = sampleRealTerrestrialField('soil', lat, lon, this.config.profile, null);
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

  /** Renders real OSM forest, woodland, park, and protected_area polygons from Overpass `out geom`. */
  private drawRealOsmForestPolygons(ctx: CanvasRenderingContext2D): void {
    const forestFeatures = this.config.profile.layers.forest.value?.features ?? [];
    const fallbackMarkers = this.config.profile.markers.filter((m) => m.layer === 'forest');
    const items = forestFeatures.length > 0 ? forestFeatures : fallbackMarkers;
    if (items.length === 0) return;

    ctx.save();
    const placed: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    for (const f of items) {
      const isProtected = f.category === 'protected_area';
      if (f.geometry && f.geometry.length >= 3) {
        const pts = f.geometry
          .map(([lat, lon]) => this.latLngToContainerPixel(lat, lon))
          .filter((p): p is { x: number; y: number } => p !== null);
        if (pts.length >= 3) {
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
          ctx.closePath();
          ctx.fillStyle = isProtected
            ? `rgba(20, 83, 45, ${(this.config.fieldOpacity * 0.44).toFixed(2)})`
            : `rgba(21, 128, 61, ${(this.config.fieldOpacity * 0.36).toFixed(2)})`;
          ctx.fill();
          ctx.strokeStyle = isProtected ? 'rgba(20, 83, 45, 0.85)' : 'rgba(21, 128, 61, 0.78)';
          ctx.lineWidth = isProtected ? 2 : 1.5;
          ctx.stroke();
        }
      }

      const pt = this.latLngToContainerPixel(f.lat, f.lon);
      if (pt) {
        ctx.fillStyle = isProtected ? '#14532d' : '#15803d';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        if (!f.unnamed) {
          this.drawCartographicBadge(ctx, pt.x, pt.y, f.name, '#15803d', placed);
        }
      }
    }
    ctx.restore();
  }

  private drawWatershedCorridors(ctx: CanvasRenderingContext2D, intensity: number): void {
    const waterFeatures = this.config.profile.layers.surface_water.value?.features ?? [];
    const fallbackMarkers = this.config.profile.markers.filter((m) => m.layer === 'surface_water');
    const items = waterFeatures.length > 0 ? waterFeatures : fallbackMarkers;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // 1. Real Major Maharashtra River Polylines (Godavari, Bhima, Krishna, Tapi, Wardha, Wainganga)
    if (intensity > 0.7) {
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

      // 2. Real Major WRD Maharashtra Reservoirs & Dams (point locations)
      const placed: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
      for (const wb of MH_WATER_BODIES) {
        const pt = this.latLngToContainerPixel(wb.lat, wb.lon);
        if (!pt) continue;
        if (pt.x < -30 || pt.x > this.width + 30 || pt.y < -30 || pt.y > this.height + 30) continue;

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

    // 3. Real OSM mapped surface-water polylines (rivers/streams/canals) and polygons (lakes/wetlands/reservoirs)
    // Zero synthetic cursor-to-pin Bezier curves.
    for (const item of items) {
      const isPolygonCat =
        item.category === 'lake_wetland' || item.category === 'dam_reservoir';
      if (item.geometry && item.geometry.length >= 2) {
        const pts = item.geometry
          .map(([lat, lon]) => this.latLngToContainerPixel(lat, lon))
          .filter((p): p is { x: number; y: number } => p !== null);
        if (pts.length >= 2) {
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
          if (isPolygonCat && pts.length >= 3) {
            ctx.closePath();
            ctx.fillStyle = `rgba(14, 165, 233, ${(0.34 * intensity).toFixed(2)})`;
            ctx.fill();
            ctx.strokeStyle = `rgba(3, 105, 161, ${(0.88 * intensity).toFixed(2)})`;
            ctx.lineWidth = 1.8;
            ctx.stroke();
          } else {
            ctx.strokeStyle = `rgba(56, 189, 248, ${(0.36 * intensity).toFixed(2)})`;
            ctx.lineWidth = 6;
            ctx.stroke();
            ctx.strokeStyle = `rgba(2, 132, 199, ${(0.92 * intensity).toFixed(2)})`;
            ctx.lineWidth = 2.4;
            ctx.stroke();
          }
          continue;
        }
      }

      // Point/node OSM water feature
      const pt = this.latLngToContainerPixel(item.lat, item.lon);
      if (!pt) continue;
      ctx.fillStyle = '#0284c7';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawInfraNetwork(ctx: CanvasRenderingContext2D, intensity: number): void {
    const center = this.latLngToContainerPixel(
      this.config.profile.place.lat,
      this.config.profile.place.lon
    );
    const infraFeatures = this.config.profile.layers.infra.value?.features ?? [];
    const fallbackMarkers = this.config.profile.markers.filter((m) => m.layer === 'infra');
    const items = infraFeatures.length > 0 ? infraFeatures : fallbackMarkers;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Calibrated geographic proximity range rings (1 km, 2 km, 4 km) locked to earth scale
    if (center && intensity > 0.7) {
      ctx.strokeStyle = 'rgba(79, 70, 229, 0.20)';
      ctx.lineWidth = 1.05;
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
      ctx.setLineDash([]);
    }

    // Real OSM mapped infrastructure geometries (highways, railways, industrial zones, hospitals, substations)
    // Zero synthetic cursor-to-pin Bezier corridors.
    const INFRA_COLOR: Record<string, string> = {
      highway: '#4f46e5',
      railway: '#0f172a',
      hospital: '#dc2626',
      substation: '#d97706',
      industrial: '#7c3aed',
    };

    for (const item of items) {
      const color = INFRA_COLOR[item.category] ?? '#4f46e5';
      const isArea = item.category === 'industrial' || item.category === 'hospital' || item.category === 'substation';
      if (item.geometry && item.geometry.length >= 2) {
        const pts = item.geometry
          .map(([lat, lon]) => this.latLngToContainerPixel(lat, lon))
          .filter((p): p is { x: number; y: number } => p !== null);
        if (pts.length >= 2) {
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
          if (isArea && pts.length >= 3) {
            ctx.closePath();
            ctx.fillStyle = `${color}28`;
            ctx.fill();
            ctx.strokeStyle = color;
            ctx.lineWidth = 1.6;
            ctx.stroke();
          } else {
            ctx.strokeStyle = `${color}38`;
            ctx.lineWidth = 5.5;
            ctx.stroke();
            ctx.strokeStyle = color;
            ctx.lineWidth = item.category === 'railway' ? 2.2 : 2.5;
            if (item.category === 'railway') ctx.setLineDash([6, 4]);
            ctx.stroke();
            ctx.setLineDash([]);
          }
          continue;
        }
      }

      const pt = this.latLngToContainerPixel(item.lat, item.lon);
      if (!pt) continue;
      ctx.fillStyle = color;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
      ctx.fill();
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
    } else if (field === 'rainfall' && this.getViewportMaxPrecipMmPerHr() > 0.1) {
      this.animateMonsoonRadarAndRain(ctx, dt);
    } else {
      ctx.clearRect(0, 0, this.width, this.height);
    }

    this.rafId = window.requestAnimationFrame(this.animate);
  };

  /** 1. WIND: Streamlines driven purely by bilinear Open-Meteo 10m wind vectors */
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
      const boost = vec.gustFactor > 0.62 ? 1.3 : 1.0;
      const alpha = (isSoloWind ? 0.86 : 0.44) * lifeAlpha * boost;

      ctx.strokeStyle = `rgba(${r},${g},${b},${Math.min(0.94, alpha).toFixed(2)})`;
      ctx.lineWidth = (isSoloWind ? 2.1 : 1.4) + vec.gustFactor * (isSoloWind ? 1.2 : 0.5);
      ctx.beginPath();
      ctx.moveTo(p.px, p.py);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();

      if (isSoloWind && vec.gustFactor > 0.55 && lifeAlpha > 0.4) {
        ctx.fillStyle = `rgba(255,255,255,${(lifeAlpha * 0.68).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 1.35, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  /** 2. AQI: Subtle wind-drifting CAMS haze motes (no fabricated red/green emitter/sink halos) */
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
    for (const mote of this.aqiMotes) {
      mote.x += (vx * mote.speed + Math.sin(timeSec + mote.phase) * 4) * dt;
      mote.y += (vy * mote.speed + Math.cos(timeSec * 0.8 + mote.phase) * 4) * dt;

      if (mote.x < -10) mote.x = this.width + 10;
      if (mote.x > this.width + 10) mote.x = -10;
      if (mote.y < -10) mote.y = this.height + 10;
      if (mote.y > this.height + 10) mote.y = -10;

      const ll = this.containerPixelToLatLng(mote.x, mote.y);
      const localAqi = ll
        ? sampleAqiField(ll.lat, ll.lng, this.config.profile, zoom, this.liveGrid)
        : (this.config.profile.layers.aqi.value?.eaqi ?? 65);
      const [r, g, b] = interpolateColorRamp(AQI_COLOR_STOPS, normalizeEaqi(localAqi));
      const twinkle = 0.45 + 0.45 * Math.sin(timeSec * 2.2 + mote.phase);

      ctx.fillStyle = `rgba(${r},${g},${b},${(twinkle * 0.32).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(mote.x, mote.y, mote.size * 2.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = `rgba(255,255,255,${(twinkle * 0.72).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(mote.x, mote.y, mote.size * 0.65, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /** 3. RAINFALL: Live precipitation streaks ONLY when viewport Open-Meteo precip > 0.1 mm/h (no Doppler sweep) */
  private animateMonsoonRadarAndRain(ctx: CanvasRenderingContext2D, dt: number): void {
    ctx.clearRect(0, 0, this.width, this.height);
    if (this.getViewportMaxPrecipMmPerHr() <= 0.1) return;

    ctx.save();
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

}
