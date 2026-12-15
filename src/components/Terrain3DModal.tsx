import {
  AlertTriangle,
  Box,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Compass,
  Copy,
  Download,
  Droplets,
  FileCode2,
  Gem,
  Grid3x3,
  Layers,
  Loader2,
  MapPin,
  Mountain,
  RefreshCw,
  Waves,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  buildExportGeometryForMode,
  deriveSubsurfaceComposition,
  type CompositionMode,
} from '../mcp/subsurface3d';
import {
  buildClippedCoastalWaterTriangles,
  buildSolidTerrainMesh,
  computeHillshadeFactor,
  exportGroupsToOBJ,
  exportTerrainBlueprintSVG,
  exportTrianglesToBinarySTL,
  formatTerrainExportSlug,
  formatTerrainModalTitle,
  generateOpenScadTerrainExport,
  sampleDrapeColor,
  sampleMeshElevationAtUV,
  shouldFetchSquareProfile,
  type DrawnSquareBounds,
  type SolidTerrainMeshData,
  type TerrainDrapeMode,
  type TerrainGridData,
} from '../mcp/terrain3d';
import { clamp01, extractMarchingSquaresSegments } from '../mcp/spatialFields';
import type { AreaProfile, LayerId } from '../types/geo';
import { buildComposedTerrainAssembly, disposeObject3D } from './subsurface3dBuilder';

type CameraPreset = 'iso' | 'top' | 'front' | 'side';

interface Terrain3DModalProps {
  profile: AreaProfile;
  focusedLayer: LayerId | null;
  customSquare?: DrawnSquareBounds | null;
  onClose: () => void;
  onToast: (msg: string) => void;
}

const DRAPE_OPTIONS: Array<{ id: TerrainDrapeMode; label: string }> = [
  { id: 'topographic', label: 'Topo' },
  { id: 'satellite_relief', label: 'Relief' },
  { id: 'aqi', label: 'AQI' },
  { id: 'rainfall', label: 'Rain' },
  { id: 'groundwater', label: 'Aquifer' },
  { id: 'minerals', label: 'Minerals' },
  { id: 'soil', label: 'Soil' },
  { id: 'forest', label: 'Forest' },
  { id: 'crops', label: 'Crops' },
];

const RADIUS_OPTIONS = [
  { km: 2, label: '4×4 km' },
  { km: 4, label: '8×8 km' },
  { km: 8, label: '16×16 km' },
];

const COMPOSITION_MODES: Array<{ id: CompositionMode; label: string; title: string }> = [
  { id: 'cutaway', label: 'Cutaway', title: 'Corner geological cutaway exposing groundwater, aquifer & minerals' },
  { id: 'xray', label: 'X-Ray', title: 'Semi-transparent surface revealing full subterranean formations' },
  { id: 'exploded', label: 'Exploded', title: 'Separated stratigraphic plates (Surface, Aquifer, Minerals, Bedrock)' },
  { id: 'solid', label: 'Solid', title: 'Complete watertight block with stratigraphic cutaway walls' },
];

const CAMERA_VIEWS: Record<CameraPreset, { pos: [number, number, number]; target: [number, number, number] }> = {
  iso: { pos: [14.5, 11.7, 14.5], target: [0, 1.35, 0] },
  top: { pos: [0.01, 19.8, 1.2], target: [0, 1.5, 0] },
  front: { pos: [0, 4.4, 16.8], target: [0, 1.8, 0] },
  side: { pos: [16.8, 4.4, 0], target: [0, 1.8, 0] },
};

const MARKER_COLORS: Record<string, number> = {
  surface_water: 0x0284c7,
  forest: 0x15803d,
  minerals: 0xb45309,
  infra: 0x4f46e5,
  groundwater: 0x0d9488,
  aqi: 0xdc2626,
};

function initialDrapeForLayer(focusedLayer: LayerId | null): TerrainDrapeMode {
  if (!focusedLayer) return 'topographic';
  const supported: TerrainDrapeMode[] = [
    'aqi',
    'rainfall',
    'groundwater',
    'minerals',
    'soil',
    'forest',
    'crops',
  ];
  return supported.includes(focusedLayer as TerrainDrapeMode)
    ? (focusedLayer as TerrainDrapeMode)
    : 'topographic';
}

function buildSurfaceCanvasTexture(
  grid: TerrainGridData,
  mesh: SolidTerrainMeshData,
  drapeMode: TerrainDrapeMode,
  showContours: boolean,
  profile: AreaProfile,
  maxAnisotropy: number
): THREE.CanvasTexture {
  const texSize = 512;
  const canvas = document.createElement('canvas');
  canvas.width = texSize;
  canvas.height = texSize;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(texSize, texSize);
  const data = img.data;

  const res = mesh.resolution;
  const elev = mesh.sampledElevations;
  const sMin = mesh.sampledMinM;
  const reliefSpan = mesh.reliefSpanM;
  const spanM = Math.max(200, grid.radius_km * 2 * 1000);
  const pixelCellM = spanM / (texSize - 1);
  const eps = 1 / (texSize - 1);

  for (let py = 0; py < texSize; py++) {
    const v = py / (texSize - 1);
    const lat = grid.bounds.north - v * (grid.bounds.north - grid.bounds.south);
    for (let px = 0; px < texSize; px++) {
      const u = px / (texSize - 1);
      const lon = grid.bounds.west + u * (grid.bounds.east - grid.bounds.west);
      const e = sampleMeshElevationAtUV(mesh, u, v);
      const eNorm = clamp01((e - sMin) / reliefSpan);

      // True central-difference hillshade in [0.65, 1.0] (flat = 1.0, zero >255 highlight clipping)
      const eLeft = sampleMeshElevationAtUV(mesh, u - eps, v);
      const eRight = sampleMeshElevationAtUV(mesh, u + eps, v);
      const eUp = sampleMeshElevationAtUV(mesh, u, v - eps);
      const eDown = sampleMeshElevationAtUV(mesh, u, v + eps);
      const shade = computeHillshadeFactor(
        eLeft,
        eRight,
        eUp,
        eDown,
        pixelCellM,
        mesh.exaggeration
      );

      const [r, g, b] = sampleDrapeColor(drapeMode, lat, lon, eNorm, profile);
      const idx = (py * texSize + px) * 4;
      data[idx] = Math.min(255, Math.round(r * shade));
      data[idx + 1] = Math.min(255, Math.round(g * shade));
      data[idx + 2] = Math.min(255, Math.round(b * shade));
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  if (showContours) {
    const stepPx = texSize / (res - 1);
    const levels = 11;
    for (let l = 1; l <= levels; l++) {
      const levelElev = sMin + (l / (levels + 1)) * reliefSpan;
      const segs = extractMarchingSquaresSegments(elev, res, res, levelElev, stepPx);
      if (segs.length === 0) continue;
      const isMajor = l % 3 === 0;
      ctx.beginPath();
      for (const s of segs) {
        ctx.moveTo(s.x1, s.y1);
        ctx.lineTo(s.x2, s.y2);
      }
      ctx.strokeStyle = isMajor ? 'rgba(20, 22, 25, 0.52)' : 'rgba(20, 22, 25, 0.24)';
      ctx.lineWidth = isMajor ? 1.5 : 0.85;
      ctx.stroke();
    }
  }

  // Subtle architectural border framing line at the edge of the block
  ctx.strokeStyle = 'rgba(20, 22, 25, 0.28)';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, texSize - 2, texSize - 2);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = Math.min(8, maxAnisotropy);
  texture.needsUpdate = true;
  return texture;
}

function buildContactShadowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, size * 0.12, size / 2, size / 2, size * 0.5);
  grad.addColorStop(0, 'rgba(20, 22, 25, 0.34)');
  grad.addColorStop(0.55, 'rgba(20, 22, 25, 0.16)');
  grad.addColorStop(1, 'rgba(20, 22, 25, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

function buildCardinalPlateTexture(letter: string, accent = false): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = accent ? '#dc2626' : '#334155';
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, 46, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 54px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(letter, size / 2, size / 2 + 2);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function Terrain3DModal({
  profile,
  focusedLayer,
  customSquare = null,
  onClose,
  onToast,
}: Terrain3DModalProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);

  const [useDrawnBounds, setUseDrawnBounds] = useState<boolean>(Boolean(customSquare));
  const [radiusKm, setRadiusKm] = useState<number>(() =>
    customSquare ? Math.max(0.2, customSquare.spanKm * 0.5) : 4
  );
  const [exaggeration, setExaggeration] = useState<number>(2.8);
  const [drapeMode, setDrapeMode] = useState<TerrainDrapeMode>(() =>
    initialDrapeForLayer(focusedLayer)
  );
  const [showContours, setShowContours] = useState<boolean>(true);
  const [showWireframe, setShowWireframe] = useState<boolean>(false);
  const [showPins, setShowPins] = useState<boolean>(true);
  const [compositionMode, setCompositionMode] = useState<CompositionMode>('cutaway');
  const [showGroundwater, setShowGroundwater] = useState<boolean>(true);
  const [showAquifer, setShowAquifer] = useState<boolean>(true);
  const [showMinerals, setShowMinerals] = useState<boolean>(true);
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('iso');
  const [dockExpanded, setDockExpanded] = useState<boolean>(true);
  const [cadDrawerOpen, setCadDrawerOpen] = useState<boolean>(false);
  const [copiedScript, setCopiedScript] = useState<boolean>(false);

  const activeSquare = useDrawnBounds && customSquare ? customSquare : null;
  const needsSquareProfile = useMemo(
    () => shouldFetchSquareProfile(profile, activeSquare),
    [profile, activeSquare]
  );

  // Task 2: Resolve AreaProfile for drawn square center when > 1 km from parent profile
  const [squareProfile, setSquareProfile] = useState<AreaProfile | null>(null);
  const [isLoadingSquareProfile, setIsLoadingSquareProfile] = useState<boolean>(false);
  const [squareProfileError, setSquareProfileError] = useState<string | null>(null);
  const [profileRetryNonce, setProfileRetryNonce] = useState<number>(0);

  useEffect(() => {
    if (!needsSquareProfile || !activeSquare) {
      setSquareProfile(null);
      setIsLoadingSquareProfile(false);
      setSquareProfileError(null);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    setIsLoadingSquareProfile(true);
    setSquareProfileError(null);
    setSquareProfile(null);

    const q = `${activeSquare.centerLat.toFixed(5)},${activeSquare.centerLon.toFixed(5)}`;
    const rKm = Math.max(0.5, Math.min(15, Number((activeSquare.spanKm * 0.5).toFixed(2))));
    fetch(`/api/profile?q=${encodeURIComponent(q)}&radius_km=${rKm}`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          const payload = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(payload?.error || `Failed to resolve district profile (HTTP ${res.status})`);
        }
        return (await res.json()) as AreaProfile;
      })
      .then((resolved) => {
        if (!cancelled) {
          setSquareProfile(resolved);
          setIsLoadingSquareProfile(false);
        }
      })
      .catch((err) => {
        if (!cancelled && !(err instanceof DOMException && err.name === 'AbortError')) {
          setSquareProfileError(
            err instanceof Error ? err.message : 'Unable to resolve area profile for drawn square'
          );
          setIsLoadingSquareProfile(false);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [needsSquareProfile, activeSquare, profileRetryNonce]);

  const effectiveProfile: AreaProfile | null = needsSquareProfile ? squareProfile : profile;

  const targetLat = activeSquare ? activeSquare.centerLat : profile.place.lat;
  const targetLon = activeSquare ? activeSquare.centerLon : profile.place.lon;
  const targetDistrict = effectiveProfile?.place.district ?? profile.place.district;
  const targetLabel = activeSquare
    ? effectiveProfile
      ? `${effectiveProfile.place.short_name} (${activeSquare.spanKm.toFixed(1)} km square)`
      : `Drawn Square (${activeSquare.centerLat.toFixed(4)}°N, ${activeSquare.centerLon.toFixed(4)}°E)`
    : profile.place.short_name;

  // Task 1: Real AWS Terrarium DEM grid (96x96 default, ZERO fallback synthesis, explicit error + retry)
  const [grid, setGrid] = useState<TerrainGridData | null>(null);
  const [isLoadingDem, setIsLoadingDem] = useState<boolean>(true);
  const [demError, setDemError] = useState<string | null>(null);
  const [demRetryNonce, setDemRetryNonce] = useState<number>(0);

  const [hoverProbe, setHoverProbe] = useState<{ lat: number; lon: number; elevM: number } | null>(
    null
  );

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setIsLoadingDem(true);
    setDemError(null);

    const params = new URLSearchParams({
      lat: String(targetLat),
      lon: String(targetLon),
      radius_km: String(activeSquare ? activeSquare.spanKm * 0.5 : radiusKm),
      grid_size: '96',
      name: targetLabel,
      district: targetDistrict,
    });
    if (activeSquare) {
      params.set('south', String(activeSquare.south));
      params.set('west', String(activeSquare.west));
      params.set('north', String(activeSquare.north));
      params.set('east', String(activeSquare.east));
    }

    fetch(`/api/terrain-grid?${params.toString()}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) {
          const payload = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(payload?.error || `Terrarium DEM request failed (HTTP ${res.status})`);
        }
        return (await res.json()) as TerrainGridData;
      })
      .then((liveGrid) => {
        if (!cancelled) {
          setGrid(liveGrid);
          setDemError(null);
          setIsLoadingDem(false);
        }
      })
      .catch((err) => {
        if (!cancelled && !(err instanceof DOMException && err.name === 'AbortError')) {
          setGrid(null);
          setDemError(
            err instanceof Error
              ? err.message
              : 'Real DEM elevation tiles are temporarily unavailable.'
          );
          setIsLoadingDem(false);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [targetLat, targetLon, targetLabel, targetDistrict, activeSquare, radiusKm, demRetryNonce]);

  // Build watertight 3D mesh at native 96x96 DEM resolution (zero procedural noise)
  const solidMesh = useMemo(
    () =>
      grid
        ? buildSolidTerrainMesh(grid, {
            resolution: grid.rows,
            exaggeration,
            worldSize: 10,
            baseThickness: 2.15,
          })
        : null,
    [grid, exaggeration]
  );

  // Derive subsurface composition strictly from the resolved effectiveProfile & grid.bounds
  const composition = useMemo(
    () => (effectiveProfile ? deriveSubsurfaceComposition(effectiveProfile, grid) : null),
    [effectiveProfile, grid]
  );

  const fileSlug = useMemo(
    () =>
      effectiveProfile
        ? formatTerrainExportSlug(effectiveProfile, activeSquare, radiusKm)
        : 'maharashtra_terrain',
    [effectiveProfile, activeSquare, radiusKm]
  );

  const modalTitle = useMemo(() => {
    if (effectiveProfile) {
      return formatTerrainModalTitle(effectiveProfile, activeSquare);
    }
    if (activeSquare) {
      return `Resolving Drawn Square (${activeSquare.centerLat.toFixed(3)}°N, ${activeSquare.centerLon.toFixed(3)}°E)…`;
    }
    return `${profile.place.short_name} · 3D Terrain Solid`;
  }, [effectiveProfile, activeSquare, profile.place.short_name]);

  const openScadBundle = useMemo(
    () => (grid ? generateOpenScadTerrainExport(grid, exaggeration, 120, fileSlug) : null),
    [grid, exaggeration, fileSlug]
  );

  // Mode-aware export geometry (Solid / Cutaway / Exploded)
  const exportGeometry = useMemo(
    () => (solidMesh ? buildExportGeometryForMode(solidMesh, compositionMode) : null),
    [solidMesh, compositionMode]
  );

  // Latest drape/contour refs so Effect A doesn't rebuild the scene graph when only drape/contours toggle
  const drapeModeRef = useRef<TerrainDrapeMode>(drapeMode);
  const showContoursRef = useRef<boolean>(showContours);
  drapeModeRef.current = drapeMode;
  showContoursRef.current = showContours;

  // Refs for persistent Three.js objects (created once, updated cleanly without recreating renderer)
  const sceneCtxRef = useRef<{
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    renderer: THREE.WebGLRenderer;
    controls: OrbitControls;
    terrainRoot: THREE.Group;
    topMeshRef: THREE.Mesh | null;
    surfaceLiftY: number;
    isSoftwareGl: boolean;
    renderNow: () => void;
    requestRender: () => void;
    flyToPreset: (preset: CameraPreset) => void;
    latestGrid: TerrainGridData | null;
    latestMesh: SolidTerrainMeshData | null;
  } | null>(null);

  // Keep latest grid/mesh in ref for raycasting hover probe
  useEffect(() => {
    if (sceneCtxRef.current) {
      sceneCtxRef.current.latestGrid = grid;
      sceneCtxRef.current.latestMesh = solidMesh;
    }
  }, [grid, solidMesh]);

  // Initialize Three.js studio scene ONCE
  useEffect(() => {
    document.body.dataset.terrain3dOpen = 'true';
    const container = mountRef.current;
    if (!container) {
      delete document.body.dataset.terrain3dOpen;
      return;
    }

    const width = Math.max(320, container.clientWidth);
    const height = Math.max(240, container.clientHeight);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    const gl = renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const unmasked = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : '';
    const rawRenderer = String(gl.getParameter(gl.RENDERER) || '');
    const isSoftwareGl = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(
      `${unmasked} ${rawRenderer}`
    );

    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isSoftwareGl ? 1 : 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.96;
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';

    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xeae8e1);
    scene.fog = new THREE.Fog(0xeae8e1, 25, 58);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.45;

    const camera = new THREE.PerspectiveCamera(40, width / height, 0.2, 120);
    camera.position.set(...CAMERA_VIEWS.iso.pos);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(...CAMERA_VIEWS.iso.target);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.minDistance = 5.5;
    controls.maxDistance = 30;
    controls.maxPolarAngle = Math.PI * 0.485;
    controls.update();

    const hemi = new THREE.HemisphereLight(0xdcebff, 0x7c7060, 0.62);
    scene.add(hemi);

    const sunKey = new THREE.DirectionalLight(0xfff1d6, 1.85);
    sunKey.position.set(-10, 12.5, -8);
    if (!isSoftwareGl) {
      sunKey.castShadow = true;
      sunKey.shadow.mapSize.set(2048, 2048);
      sunKey.shadow.camera.near = 2;
      sunKey.shadow.camera.far = 42;
      sunKey.shadow.camera.left = -9;
      sunKey.shadow.camera.right = 9;
      sunKey.shadow.camera.top = 9;
      sunKey.shadow.camera.bottom = -9;
      sunKey.shadow.bias = -0.0004;
      sunKey.shadow.normalBias = 0.025;
    }
    scene.add(sunKey);

    const rimLight = new THREE.DirectionalLight(0xc7dbf7, 0.48);
    rimLight.position.set(11, 7, 10);
    scene.add(rimLight);

    const staticStudioGroup = new THREE.Group();

    const gridHelper = new THREE.GridHelper(32, 32, 0xc7c4ba, 0xd8d5cc);
    gridHelper.position.y = -0.34;
    staticStudioGroup.add(gridHelper);

    const shadowTex = buildContactShadowTexture();
    const shadowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(15.6, 15.6),
      new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        depthWrite: false,
      })
    );
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.y = -0.335;
    staticStudioGroup.add(shadowPlane);

    const plinthShape = new THREE.Shape();
    const ph = 5.18;
    const corner = 0.22;
    plinthShape.moveTo(-ph + corner, -ph);
    plinthShape.lineTo(ph - corner, -ph);
    plinthShape.quadraticCurveTo(ph, -ph, ph, -ph + corner);
    plinthShape.lineTo(ph, ph - corner);
    plinthShape.quadraticCurveTo(ph, ph, ph - corner, ph);
    plinthShape.lineTo(-ph + corner, ph);
    plinthShape.quadraticCurveTo(-ph, ph, -ph, ph - corner);
    plinthShape.lineTo(-ph, -ph + corner);
    plinthShape.quadraticCurveTo(-ph, -ph, -ph + corner, -ph);

    const plinthGeo = new THREE.ExtrudeGeometry(plinthShape, {
      depth: 0.22,
      bevelEnabled: true,
      bevelThickness: 0.055,
      bevelSize: 0.06,
      bevelSegments: 2,
    });
    plinthGeo.rotateX(Math.PI / 2);
    plinthGeo.translate(0, -0.055, 0);
    const plinthMesh = new THREE.Mesh(
      plinthGeo,
      new THREE.MeshStandardMaterial({
        color: 0x2a2b2f,
        roughness: 0.42,
        metalness: 0.18,
      })
    );
    plinthMesh.receiveShadow = !isSoftwareGl;
    staticStudioGroup.add(plinthMesh);

    const collarMesh = new THREE.Mesh(
      new THREE.BoxGeometry(10.08, 0.045, 10.08),
      new THREE.MeshStandardMaterial({
        color: 0xb89c6e,
        roughness: 0.35,
        metalness: 0.55,
      })
    );
    collarMesh.position.y = -0.022;
    staticStudioGroup.add(collarMesh);

    const cardinals: Array<{ letter: string; x: number; z: number; accent?: boolean }> = [
      { letter: 'N', x: 0, z: -5.95, accent: true },
      { letter: 'S', x: 0, z: 5.95 },
      { letter: 'E', x: 5.95, z: 0 },
      { letter: 'W', x: -5.95, z: 0 },
    ];
    for (const c of cardinals) {
      const plateTex = buildCardinalPlateTexture(c.letter, c.accent);
      const plate = new THREE.Mesh(
        new THREE.PlaneGeometry(0.62, 0.62),
        new THREE.MeshBasicMaterial({ map: plateTex, transparent: true, depthWrite: false })
      );
      plate.rotation.x = -Math.PI / 2;
      plate.position.set(c.x, -0.32, c.z);
      staticStudioGroup.add(plate);
    }

    scene.add(staticStudioGroup);

    const terrainRoot = new THREE.Group();
    scene.add(terrainRoot);

    let dirty = false;
    let painting = false;
    let disposed = false;
    let suppressControlChange = false;
    let rafId = 0;

    const safeControlsUpdate = (): boolean => {
      suppressControlChange = true;
      const moved = controls.update();
      suppressControlChange = false;
      return moved;
    };

    let tween: {
      startPos: THREE.Vector3;
      endPos: THREE.Vector3;
      startTarget: THREE.Vector3;
      endTarget: THREE.Vector3;
      startMs: number;
      durationMs: number;
    } | null = null;

    const afterDraw = (cb: () => void) => {
      if (isSoftwareGl && gl instanceof WebGL2RenderingContext) {
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          if (disposed) {
            if (sync) gl.deleteSync(sync);
            return;
          }
          if (!sync || gl.clientWaitSync(sync, 0, 0) !== gl.TIMEOUT_EXPIRED) {
            if (sync) gl.deleteSync(sync);
            setTimeout(cb, 0);
          } else {
            setTimeout(poll, 16);
          }
        };
        setTimeout(poll, 0);
      } else {
        rafId = requestAnimationFrame(cb);
      }
    };

    const drawStep = () => {
      if (disposed) return;

      if (tween) {
        const rawT = clamp01((performance.now() - tween.startMs) / tween.durationMs);
        const ease = 1 - Math.pow(1 - rawT, 3);
        camera.position.lerpVectors(tween.startPos, tween.endPos, ease);
        controls.target.lerpVectors(tween.startTarget, tween.endTarget, ease);
        if (rawT >= 1) {
          tween = null;
        } else {
          dirty = true;
        }
      }

      const moved = safeControlsUpdate();
      if (controls.enableDamping && moved) {
        dirty = true;
      }

      renderer.render(scene, camera);

      if (dirty || tween) {
        dirty = false;
        afterDraw(drawStep);
      } else {
        painting = false;
      }
    };

    const requestRender = () => {
      if (disposed || suppressControlChange) return;
      dirty = true;
      if (!painting) {
        painting = true;
        rafId = requestAnimationFrame(() => {
          dirty = false;
          drawStep();
        });
      }
    };

    const renderNow = () => {
      if (disposed) return;
      safeControlsUpdate();
      renderer.render(scene, camera);
    };

    const flyToPreset = (preset: CameraPreset) => {
      const cfg = CAMERA_VIEWS[preset];
      if (isSoftwareGl) {
        tween = null;
        camera.position.set(...cfg.pos);
        controls.target.set(...cfg.target);
        safeControlsUpdate();
        renderer.render(scene, camera);
      } else {
        tween = {
          startPos: camera.position.clone(),
          endPos: new THREE.Vector3(...cfg.pos),
          startTarget: controls.target.clone(),
          endTarget: new THREE.Vector3(...cfg.target),
          startMs: performance.now(),
          durationMs: 260,
        };
        requestRender();
      }
    };

    controls.addEventListener('change', requestRender);
    controls.addEventListener('start', () => {
      tween = null;
    });

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.max(320, Math.floor(entry.contentRect.width));
      const h = Math.max(240, Math.floor(entry.contentRect.height));
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      renderNow();
    });
    ro.observe(container);

    // Task 5.2: Hover raycast probe sampling `mesh.sampledElevations` directly at hit UV (within < 0.5 m of DEM)
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let lastProbeTs = 0;

    const onPointerMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - lastProbeTs < 45) return;
      lastProbeTs = now;
      const ctx = sceneCtxRef.current;
      if (!ctx || !ctx.topMeshRef || !ctx.latestGrid || !ctx.latestMesh) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObject(ctx.topMeshRef, false);
      if (hits.length > 0) {
        const hit = hits[0];
        const g = ctx.latestGrid;
        const m = ctx.latestMesh;
        const u = hit.uv
          ? clamp01(hit.uv.x)
          : clamp01((hit.point.x + m.worldSize * 0.5) / m.worldSize);
        const v = hit.uv
          ? clamp01(1 - hit.uv.y)
          : clamp01((hit.point.z + m.worldSize * 0.5) / m.worldSize);
        const lat = g.bounds.north - v * (g.bounds.north - g.bounds.south);
        const lon = g.bounds.west + u * (g.bounds.east - g.bounds.west);
        const exactElevM = sampleMeshElevationAtUV(m, u, v);
        setHoverProbe({ lat, lon, elevM: Math.round(exactElevM * 10) / 10 });
      } else {
        setHoverProbe(null);
      }
    };

    const onPointerLeave = () => setHoverProbe(null);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerleave', onPointerLeave);

    sceneCtxRef.current = {
      scene,
      camera,
      renderer,
      controls,
      terrainRoot,
      topMeshRef: null,
      surfaceLiftY: 0,
      isSoftwareGl,
      renderNow,
      requestRender,
      flyToPreset,
      latestGrid: grid,
      latestMesh: solidMesh,
    };

    renderNow();

    return () => {
      delete document.body.dataset.terrain3dOpen;
      disposed = true;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      controls.dispose();
      disposeObject3D(terrainRoot);
      disposeObject3D(staticStudioGroup);
      envRT.dispose();
      pmrem.dispose();
      renderer.dispose();
      sceneCtxRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Effect A: Rebuild 3D geometry assembly when DEM, composition, mode, or structural toggles change
  useEffect(() => {
    const ctx = sceneCtxRef.current;
    if (!ctx) return;

    disposeObject3D(ctx.terrainRoot);
    ctx.terrainRoot.clear();
    ctx.topMeshRef = null;

    if (!grid || !solidMesh || !composition || !effectiveProfile) {
      ctx.renderNow();
      return;
    }

    const maxAniso = ctx.renderer.capabilities.getMaxAnisotropy();

    const surfaceTex = buildSurfaceCanvasTexture(
      grid,
      solidMesh,
      drapeModeRef.current,
      showContoursRef.current,
      effectiveProfile,
      maxAniso
    );

    const { root: composedGroup, topMesh, surfaceLiftY, cutWorldX, cutWorldZ } =
      buildComposedTerrainAssembly({
        solidMesh,
        surfaceTex,
        composition,
        mode: compositionMode,
        visibility: {
          groundwater: showGroundwater,
          aquifer: showAquifer,
          minerals: showMinerals,
        },
        showWireframe,
        isSoftwareGl: ctx.isSoftwareGl,
        maxAnisotropy: maxAniso,
      });

    ctx.terrainRoot.add(composedGroup);
    ctx.topMeshRef = topMesh;
    ctx.surfaceLiftY = surfaceLiftY;

    // Task 5.3: Strictly clipped coastal water mesh (DEM <= 0.5 m only, clipped out of cutaway SE quadrant)
    if (compositionMode !== 'exploded') {
      const coastal = buildClippedCoastalWaterTriangles(
        solidMesh,
        0.5,
        compositionMode === 'cutaway' ? { cutWorldX, cutWorldZ } : null
      );
      if (coastal) {
        const coastalGeo = new THREE.BufferGeometry();
        coastalGeo.setAttribute('position', new THREE.BufferAttribute(coastal.positions, 3));
        coastalGeo.setAttribute('uv', new THREE.BufferAttribute(coastal.uvs, 2));
        coastalGeo.computeVertexNormals();
        const coastalMesh = new THREE.Mesh(
          coastalGeo,
          new THREE.MeshStandardMaterial({
            color: 0x0284c7,
            roughness: 0.2,
            metalness: 0.08,
            transparent: true,
            opacity: 0.42,
            depthWrite: false,
          })
        );
        coastalMesh.renderOrder = 3;
        ctx.terrainRoot.add(coastalMesh);
      }
    }

    // Grounded Composite 3D Pins (Selected Site Beacon + Mapped Feature Pins from effectiveProfile)
    if (showPins) {
      const half = solidMesh.worldSize * 0.5;
      const pinsGroup = new THREE.Group();
      pinsGroup.position.y = surfaceLiftY;

      // Center Selected Site Beacon (anchored flush at groundHeightAt(0,0); guaranteed clear of cutaway >= 0.56)
      const centerY = solidMesh.groundHeightAt(0, 0);
      const beaconGroup = new THREE.Group();
      beaconGroup.position.set(0, centerY, 0);

      const baseRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.24, 0.032, 12, 28),
        new THREE.MeshStandardMaterial({
          color: 0x1d4ed8,
          emissive: 0x1d4ed8,
          emissiveIntensity: 0.22,
          roughness: 0.3,
          metalness: 0.2,
        })
      );
      baseRing.rotation.x = Math.PI / 2;
      baseRing.position.y = 0.03;
      beaconGroup.add(baseRing);

      const stem = new THREE.Mesh(
        new THREE.CylinderGeometry(0.025, 0.035, 0.85, 12),
        new THREE.MeshStandardMaterial({ color: 0x141619, roughness: 0.35, metalness: 0.65 })
      );
      stem.position.y = 0.425;
      beaconGroup.add(stem);

      const head = new THREE.Mesh(
        new THREE.SphereGeometry(0.145, 20, 16),
        new THREE.MeshStandardMaterial({
          color: 0x2563eb,
          emissive: 0x1d4ed8,
          emissiveIntensity: 0.18,
          roughness: 0.22,
          metalness: 0.12,
        })
      );
      head.position.y = 0.92;
      beaconGroup.add(head);

      pinsGroup.add(beaconGroup);

      // Mapped Landmarks inside the terrain bounding box from effectiveProfile
      const inBoundsMarkers = effectiveProfile.markers
        .filter(
          (m) =>
            m.lat <= grid.bounds.north &&
            m.lat >= grid.bounds.south &&
            m.lon >= grid.bounds.west &&
            m.lon <= grid.bounds.east
        )
        .slice(0, 12);

      for (const m of inBoundsMarkers) {
        const u = (m.lon - grid.bounds.west) / Math.max(1e-6, grid.bounds.east - grid.bounds.west);
        const v = (grid.bounds.north - m.lat) / Math.max(1e-6, grid.bounds.north - grid.bounds.south);
        const wx = -half + u * solidMesh.worldSize;
        const wz = -half + v * solidMesh.worldSize;
        if (compositionMode === 'cutaway' && wx > cutWorldX && wz > cutWorldZ) continue;

        const wy = solidMesh.groundHeightAt(wx, wz);
        const pinColor = MARKER_COLORS[m.layer] ?? 0x334155;
        const pin = new THREE.Group();
        pin.position.set(wx, wy, wz);

        const post = new THREE.Mesh(
          new THREE.CylinderGeometry(0.016, 0.022, 0.44, 8),
          new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.4, metalness: 0.5 })
        );
        post.position.y = 0.22;
        pin.add(post);

        const cap = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.095, 0),
          new THREE.MeshStandardMaterial({
            color: pinColor,
            roughness: 0.3,
            metalness: 0.15,
          })
        );
        cap.position.y = 0.48;
        pin.add(cap);

        pinsGroup.add(pin);
      }

      ctx.terrainRoot.add(pinsGroup);
    }

    ctx.renderNow();
  }, [
    grid,
    solidMesh,
    composition,
    compositionMode,
    showGroundwater,
    showAquifer,
    showMinerals,
    showWireframe,
    showPins,
    effectiveProfile,
  ]);

  // Effect B (Task 3.7): Fast surface texture swap on drapeMode / showContours toggle WITHOUT rebuilding scene graph
  useEffect(() => {
    const ctx = sceneCtxRef.current;
    if (!ctx || !ctx.topMeshRef || !grid || !solidMesh || !effectiveProfile) return;
    const mat = ctx.topMeshRef.material;
    if (!(mat instanceof THREE.MeshStandardMaterial)) return;

    const maxAniso = ctx.renderer.capabilities.getMaxAnisotropy();
    const nextTex = buildSurfaceCanvasTexture(
      grid,
      solidMesh,
      drapeMode,
      showContours,
      effectiveProfile,
      maxAniso
    );
    const oldTex = mat.map;
    mat.map = nextTex;
    mat.needsUpdate = true;
    if (oldTex && oldTex !== nextTex) {
      oldTex.dispose();
    }
    ctx.renderNow();
    // Only swap texture when drapeMode or showContours change; full rebuild effect handles grid/mesh/profile changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drapeMode, showContours]);

  const handleSelectCamera = useCallback((preset: CameraPreset) => {
    setCameraPreset(preset);
    sceneCtxRef.current?.flyToPreset(preset);
  }, []);

  const triggerDownload = useCallback(
    (blob: Blob, filename: string, toastLabel: string) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      onToast(toastLabel);
    },
    [onToast]
  );

  const handleExportSTL = () => {
    if (!solidMesh || !exportGeometry) return;
    const bytes = exportTrianglesToBinarySTL(
      exportGeometry.triangles,
      solidMesh.worldSize,
      120,
      `Maharashtra Geo MCP 3D Terrain (${exportGeometry.modeLabel}, mm)`
    );
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    triggerDownload(
      new Blob([buffer], { type: 'model/stl' }),
      `${fileSlug}_${compositionMode}_terrain.stl`,
      `Exported ${exportGeometry.modeLabel} Binary STL (${exportGeometry.triangleCount.toLocaleString()} tris)`
    );
  };

  const handleExportOBJ = () => {
    if (!solidMesh || !exportGeometry) return;
    const obj = exportGroupsToOBJ(
      exportGeometry.groups,
      `${fileSlug}_${compositionMode}_terrain`,
      `Mode: ${exportGeometry.modeLabel}, Exaggeration: ${solidMesh.exaggeration.toFixed(2)}x`
    );
    triggerDownload(
      new Blob([obj], { type: 'text/plain;charset=utf-8' }),
      `${fileSlug}_${compositionMode}_terrain.obj`,
      `Exported ${exportGeometry.modeLabel} Wavefront OBJ (${exportGeometry.triangleCount.toLocaleString()} tris)`
    );
  };

  const handleExportBlueprintSVG = () => {
    if (!grid) return;
    const svg = exportTerrainBlueprintSVG(grid, exaggeration);
    triggerDownload(
      new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }),
      `${fileSlug}_elevation_blueprint.svg`,
      `Exported dimensioned elevation blueprint (.svg)`
    );
  };

  const handleDownloadOpenScad = () => {
    if (!openScadBundle) return;
    triggerDownload(
      new Blob([openScadBundle.scad], { type: 'text/plain;charset=utf-8' }),
      openScadBundle.scadFilename,
      `Downloaded OpenSCAD script (${openScadBundle.scadFilename})`
    );
  };

  const handleDownloadHeightmapDat = () => {
    if (!openScadBundle) return;
    triggerDownload(
      new Blob([openScadBundle.dat], { type: 'text/plain;charset=utf-8' }),
      openScadBundle.datFilename,
      `Downloaded ${openScadBundle.rows}×${openScadBundle.cols} DEM heightmap (${openScadBundle.datFilename})`
    );
  };

  const handleCopyScript = async () => {
    if (!openScadBundle) return;
    try {
      await navigator.clipboard.writeText(openScadBundle.scad);
      setCopiedScript(true);
      onToast('Copied executable OpenSCAD script');
      window.setTimeout(() => setCopiedScript(false), 1800);
    } catch {
      onToast('Clipboard unavailable');
    }
  };

  const isBusy = isLoadingDem || isLoadingSquareProfile;
  const activeError = demError || squareProfileError;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="3D Terrain Model Studio"
      className="fixed inset-0 z-[1050] flex flex-col overflow-hidden bg-[#eae8e1]"
    >
      {/* Full-Viewport 3D WebGL Canvas (Zero backdrop-blur overlays anywhere on top!) */}
      <div ref={mountRef} className="h-full w-full cursor-grab active:cursor-grabbing" />

      {/* Explicit Loading State Overlay when awaiting real Terrarium DEM or drawn square profile */}
      {isBusy && !grid && !activeError && (
        <div
          data-testid="terrain3d-loading"
          className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center"
        >
          <div className="flex items-center gap-3 rounded-[14px] border border-[rgba(20,22,25,0.14)] bg-white px-5 py-3.5 shadow-[0_12px_28px_rgba(20,22,25,0.14)]">
            <Loader2 className="h-5 w-5 animate-spin text-[#1d4ed8]" />
            <div>
              <div className="text-[13px] font-semibold text-[#141619]">
                {isLoadingSquareProfile
                  ? 'Resolving Drawn Square District & Geology…'
                  : 'Fetching Real Terrarium DEM Tiles (96×96)…'}
              </div>
              <div className="text-[11px] text-[#525866]">
                Sampling ≤30 m elevation tiles with zero synthetic terrain
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Error + Retry Overlay (never falls back to synthetic terrain or stale district profile) */}
      {activeError && (
        <div
          data-testid="terrain3d-error"
          className="absolute inset-0 z-20 flex items-center justify-center p-4"
        >
          <div className="w-[min(440px,100%)] rounded-[16px] border border-red-200 bg-white p-5 shadow-[0_16px_40px_rgba(20,22,25,0.18)]">
            <div className="mb-2 flex items-center gap-2 text-red-700">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <h3 className="text-[14px] font-semibold">
                {demError ? 'Real DEM Tiles Unavailable' : 'Drawn Square Profile Lookup Failed'}
              </h3>
            </div>
            <p className="mb-4 text-[12.5px] leading-relaxed text-[#434954]">
              {activeError}
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="h-8 cursor-pointer rounded-[8px] border border-[rgba(20,22,25,0.14)] bg-white px-3 text-[12px] font-medium text-[#141619] hover:bg-[#f4f4f1]"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  if (demError) setDemRetryNonce((n) => n + 1);
                  if (squareProfileError) setProfileRetryNonce((n) => n + 1);
                }}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[8px] bg-[#141619] px-3.5 text-[12px] font-medium text-white hover:bg-[#2a2d33]"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Retry</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Compact Top Header Bar (solid surface, no backdrop-blur over WebGL) */}
      <div className="pointer-events-none absolute top-3 right-3 left-3 z-20 flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-col gap-1.5">
          <div className="pointer-events-auto flex items-center gap-3 rounded-[14px] border border-[rgba(20,22,25,0.12)] bg-white px-3.5 py-2 shadow-[0_6px_20px_rgba(20,22,25,0.10)]">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[#141619] text-white">
              <Mountain className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-[13.5px] font-semibold text-[#141619]">
                  {modalTitle}
                </h2>
                {isBusy && (
                  <span className="inline-flex items-center gap-1 rounded-[6px] bg-[#eff6ff] px-1.5 py-0.5 text-[10.5px] font-medium text-[#1d4ed8]">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    {isLoadingSquareProfile ? 'Profile' : 'DEM'}
                  </span>
                )}
              </div>
              <div className="font-mono-tabular flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-[#525866]">
                {grid ? (
                  <>
                    <span>
                      {grid.min_m}–{grid.max_m} m ASL
                    </span>
                    <span>·</span>
                    <span>Relief {grid.relief_m} m</span>
                    <span>·</span>
                    <span>
                      {(grid.radius_km * 2).toFixed(1)}×{(grid.radius_km * 2).toFixed(1)} km
                    </span>
                    <span>·</span>
                    <span>
                      {grid.rows}×{grid.cols} ({grid.spacing_m} m)
                    </span>
                    <span className="hidden md:inline">
                      · {grid.source_label || `${grid.source}${grid.zoom !== undefined ? ` z${grid.zoom}` : ''}`}
                    </span>
                  </>
                ) : (
                  <span>Awaiting real Terrarium DEM elevation grid…</span>
                )}
              </div>
            </div>
          </div>

          {/* Task 4.1: Explicit In-Scene Vertical Scale / Schematic Stratigraphy Disclosure Badge */}
          {composition && (
            <div
              data-testid="vertical-scale-badge"
              className="pointer-events-auto inline-flex w-fit items-center gap-2 rounded-[10px] border border-[rgba(20,22,25,0.12)] bg-white px-2.5 py-1 text-[10.5px] text-[#434954] shadow-[0_4px_12px_rgba(20,22,25,0.08)]"
            >
              <span className="font-semibold text-[#141619]">
                Surface: True Scale ×{exaggeration.toFixed(1)}
              </span>
              <span className="text-[#94a3b8]">|</span>
              <span>{composition.verticalScaleLabel}</span>
            </div>
          )}
        </div>

        {/* Right Controls: Live Elevation Probe + OpenSCAD + Close */}
        <div className="pointer-events-auto flex items-center gap-2">
          {hoverProbe && (
            <div
              data-testid="terrain-hover-probe"
              className="font-mono-tabular hidden items-center gap-2 rounded-[12px] border border-[rgba(20,22,25,0.12)] bg-white px-3 py-2 text-[11.5px] text-[#141619] shadow-[0_4px_14px_rgba(20,22,25,0.08)] md:flex"
            >
              <Compass className="h-3.5 w-3.5 text-[#1d4ed8]" />
              <span>
                {hoverProbe.lat.toFixed(4)}°N, {hoverProbe.lon.toFixed(4)}°E
              </span>
              <span className="font-semibold text-[#1d4ed8]">{hoverProbe.elevM} m</span>
            </div>
          )}

          <button
            type="button"
            disabled={!openScadBundle}
            onClick={() => setCadDrawerOpen((prev) => !prev)}
            className={`inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-[12px] border px-3 text-[12.5px] font-medium shadow-[0_4px_14px_rgba(20,22,25,0.08)] transition-colors disabled:opacity-50 ${
              cadDrawerOpen
                ? 'border-[#141619] bg-[#141619] text-white'
                : 'border-[rgba(20,22,25,0.12)] bg-white text-[#141619] hover:bg-[#f4f4f1]'
            }`}
          >
            <Code2 className="h-4 w-4" />
            <span className="hidden sm:inline">OpenSCAD</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close 3D Terrain Studio"
            className="inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-[12px] border border-[rgba(20,22,25,0.12)] bg-white text-[#141619] shadow-[0_4px_14px_rgba(20,22,25,0.08)] transition-colors hover:bg-[#f4f4f1]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Task 5.4: Dismissible Executable OpenSCAD Script + Heightmap .dat Drawer */}
      {cadDrawerOpen && openScadBundle && (
        <div
          data-testid="openscad-drawer"
          className="absolute top-[64px] right-3 z-30 w-[min(500px,calc(100%-24px))] rounded-[14px] border border-[rgba(20,22,25,0.14)] bg-white p-3.5 shadow-[0_14px_34px_rgba(20,22,25,0.16)]"
        >
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[12.5px] font-semibold text-[#141619]">
                Executable OpenSCAD Terrain Export
              </div>
              <div className="text-[11px] text-[#6c7380]">
                {openScadBundle.rows}×{openScadBundle.cols} DEM ({openScadBundle.spacing_m} m) ·
                Keep <span className="font-mono">{openScadBundle.datFilename}</span> alongside{' '}
                <span className="font-mono">.scad</span>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleDownloadHeightmapDat}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[8px] border border-[rgba(20,22,25,0.12)] bg-[#f7f7f4] px-2 text-[11px] font-medium text-[#141619] hover:bg-[#ecece6]"
              >
                <Download className="h-3 w-3" />
                <span>.dat</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadOpenScad}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[8px] border border-[rgba(20,22,25,0.12)] bg-[#f7f7f4] px-2 text-[11px] font-medium text-[#141619] hover:bg-[#ecece6]"
              >
                <Download className="h-3 w-3" />
                <span>.scad</span>
              </button>
              <button
                type="button"
                onClick={() => void handleCopyScript()}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[8px] bg-[#141619] px-2.5 text-[11px] font-medium text-white hover:bg-[#2a2d33]"
              >
                {copiedScript ? <Check className="h-3.5 w-3.5 text-[#86efac]" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copiedScript ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>
          <pre className="max-h-[250px] overflow-auto rounded-[10px] bg-[#18191c] p-3 font-mono text-[11px] leading-relaxed text-[#e5e7eb]">
            {openScadBundle.scad}
          </pre>
        </div>
      )}

      {/* Single Collapsible Bottom Control Dock (Unobstructed 3D Center, Solid Surface) */}
      <div className="pointer-events-none absolute right-3 bottom-3 left-3 z-20 flex justify-center">
        <div className="pointer-events-auto w-[min(1220px,100%)] rounded-[16px] border border-[rgba(20,22,25,0.14)] bg-white shadow-[0_12px_32px_rgba(20,22,25,0.14)]">
          {/* Primary Compact Row: Composition Mode + Camera Presets + Span + Mode-Aware Exports */}
          <div className="flex flex-wrap items-center justify-between gap-1.5 px-3 py-1.5 lg:flex-nowrap">
            {/* 3D Geological Composition Modes */}
            <div className="flex shrink-0 items-center gap-1">
              <span className="mr-0.5 hidden text-[10.5px] font-semibold tracking-wide text-[#6c7380] uppercase sm:inline">
                Model
              </span>
              <div className="flex items-center rounded-[8px] bg-[#f2f2ee] p-0.5">
                {COMPOSITION_MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    title={m.title}
                    onClick={() => setCompositionMode(m.id)}
                    className={`h-6 cursor-pointer rounded-[6px] px-2 text-[11px] font-medium whitespace-nowrap transition-colors ${
                      compositionMode === m.id
                        ? 'bg-[#141619] text-white shadow-xs'
                        : 'text-[#434954] hover:text-[#141619]'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            {/* 4-View Camera Presets */}
            <div className="flex shrink-0 items-center gap-1">
              <span className="mr-0.5 hidden text-[10.5px] font-semibold tracking-wide text-[#6c7380] uppercase xl:inline">
                View
              </span>
              {(['iso', 'top', 'front', 'side'] as CameraPreset[]).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => handleSelectCamera(preset)}
                  className={`h-6 cursor-pointer rounded-[7px] px-2 text-[11px] font-medium capitalize transition-colors ${
                    cameraPreset === preset
                      ? 'bg-[#141619] text-white'
                      : 'bg-[#f2f2ee] text-[#434954] hover:bg-[#e5e5df] hover:text-[#141619]'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>

            {/* Area Span + Quick Toggles */}
            <div className="flex shrink-0 items-center gap-1">
              <div className="flex items-center rounded-[8px] bg-[#f2f2ee] p-0.5">
                {customSquare && (
                  <button
                    type="button"
                    title={`Drawn square (${customSquare.spanKm.toFixed(1)} × ${customSquare.spanKm.toFixed(1)} km)`}
                    onClick={() => setUseDrawnBounds(true)}
                    className={`h-6 cursor-pointer rounded-[6px] px-1.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                      useDrawnBounds
                        ? 'bg-[#1d4ed8] text-white shadow-xs'
                        : 'text-[#525866] hover:text-[#141619]'
                    }`}
                  >
                    Drawn
                  </button>
                )}
                {RADIUS_OPTIONS.map((opt) => (
                  <button
                    key={opt.km}
                    type="button"
                    onClick={() => {
                      setUseDrawnBounds(false);
                      setRadiusKm(opt.km);
                    }}
                    className={`h-6 cursor-pointer rounded-[6px] px-1.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                      !useDrawnBounds && radiusKm === opt.km
                        ? 'bg-white text-[#141619] shadow-xs'
                        : 'text-[#525866] hover:text-[#141619]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => setShowContours((p) => !p)}
                title="Toggle elevation contour lines"
                aria-label="Toggle contours"
                className={`inline-flex h-6 cursor-pointer items-center gap-1 rounded-[7px] px-1.5 text-[11px] font-medium transition-colors ${
                  showContours
                    ? 'bg-[#e8eefc] text-[#1d4ed8]'
                    : 'bg-[#f2f2ee] text-[#525866] hover:text-[#141619]'
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                <span className="hidden 2xl:inline">Contours</span>
              </button>

              <button
                type="button"
                onClick={() => setShowWireframe((p) => !p)}
                title="Toggle mesh triangulation wireframe"
                aria-label="Toggle wireframe"
                className={`inline-flex h-6 cursor-pointer items-center gap-1 rounded-[7px] px-1.5 text-[11px] font-medium transition-colors ${
                  showWireframe
                    ? 'bg-[#e8eefc] text-[#1d4ed8]'
                    : 'bg-[#f2f2ee] text-[#525866] hover:text-[#141619]'
                }`}
              >
                <Grid3x3 className="h-3.5 w-3.5" />
                <span className="hidden 2xl:inline">Wire</span>
              </button>

              <button
                type="button"
                onClick={() => setShowPins((p) => !p)}
                title="Toggle grounded 3D landmark pins"
                aria-label="Toggle landmark pins"
                className={`inline-flex h-6 cursor-pointer items-center gap-1 rounded-[7px] px-1.5 text-[11px] font-medium transition-colors ${
                  showPins
                    ? 'bg-[#e8eefc] text-[#1d4ed8]'
                    : 'bg-[#f2f2ee] text-[#525866] hover:text-[#141619]'
                }`}
              >
                <MapPin className="h-3.5 w-3.5" />
                <span className="hidden 2xl:inline">Pins</span>
              </button>
            </div>

            {/* Mode-Aware CAD Export Bar + Expand/Collapse */}
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                disabled={!exportGeometry}
                title={exportGeometry ? `Export ${exportGeometry.modeLabel} Binary STL` : 'Waiting for DEM'}
                onClick={handleExportSTL}
                className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[7px] bg-[#141619] px-2 text-[11px] font-medium whitespace-nowrap text-white transition-colors hover:bg-[#2a2d33] disabled:opacity-45"
              >
                <Box className="h-3 w-3" />
                <span>.STL</span>
              </button>
              <button
                type="button"
                disabled={!exportGeometry}
                title={exportGeometry ? `Export ${exportGeometry.modeLabel} Wavefront OBJ` : 'Waiting for DEM'}
                onClick={handleExportOBJ}
                className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[7px] border border-[rgba(20,22,25,0.14)] bg-white px-2 text-[11px] font-medium whitespace-nowrap text-[#141619] transition-colors hover:bg-[#f2f2ee] disabled:opacity-45"
              >
                <Download className="h-3 w-3" />
                <span>.OBJ</span>
              </button>
              <button
                type="button"
                disabled={!grid}
                onClick={handleExportBlueprintSVG}
                className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[7px] border border-[rgba(20,22,25,0.14)] bg-white px-2 text-[11px] font-medium whitespace-nowrap text-[#141619] transition-colors hover:bg-[#f2f2ee] disabled:opacity-45"
              >
                <FileCode2 className="h-3 w-3" />
                <span>.SVG</span>
              </button>

              <button
                type="button"
                onClick={() => setDockExpanded((p) => !p)}
                aria-label={dockExpanded ? 'Collapse terrain controls' : 'Expand terrain controls'}
                className="ml-0.5 inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[7px] text-[#525866] hover:bg-[#f2f2ee] hover:text-[#141619]"
              >
                {dockExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {/* Secondary Collapsible Row: Subsurface Composition Toggles + Surface Drape + Relief Z */}
          {dockExpanded && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-[rgba(20,22,25,0.08)] px-3 py-2">
                {/* Subsurface Composition Layer Toggles */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold tracking-wide text-[#6c7380] uppercase">
                    Subsurface
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowGroundwater((p) => !p)}
                    className={`inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium transition-colors ${
                      showGroundwater
                        ? 'bg-[#e0f2fe] text-[#0369a1] ring-1 ring-[#7dd3fc]'
                        : 'bg-[#f4f4f0] text-[#525866] hover:text-[#141619]'
                    }`}
                  >
                    <Droplets className="h-3 w-3" />
                    <span>Groundwater</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowAquifer((p) => !p)}
                    className={`inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium transition-colors ${
                      showAquifer
                        ? 'bg-[#ccfbf1] text-[#0f766e] ring-1 ring-[#5eead4]'
                        : 'bg-[#f4f4f0] text-[#525866] hover:text-[#141619]'
                    }`}
                  >
                    <Waves className="h-3 w-3" />
                    <span>Aquifer</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowMinerals((p) => !p)}
                    className={`inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium transition-colors ${
                      showMinerals
                        ? 'bg-[#fef3c7] text-[#b45309] ring-1 ring-[#fcd34d]'
                        : 'bg-[#f4f4f0] text-[#525866] hover:text-[#141619]'
                    }`}
                  >
                    <Gem className="h-3 w-3" />
                    <span>{composition?.hasMajorMinerals ? 'Minerals' : 'Host Rock'}</span>
                  </button>
                </div>

                {/* Surface Drape Selector */}
                <div className="flex flex-wrap items-center gap-1">
                  <span className="mr-0.5 text-[11px] font-semibold tracking-wide text-[#6c7380] uppercase">
                    Drape
                  </span>
                  {DRAPE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setDrapeMode(opt.id)}
                      className={`h-6 cursor-pointer rounded-[6px] px-2 text-[11px] font-medium transition-colors ${
                        drapeMode === opt.id
                          ? 'bg-[#1d4ed8] text-white'
                          : 'bg-[#f4f4f0] text-[#434954] hover:bg-[#e7e7e1] hover:text-[#141619]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <label className="flex items-center gap-2 text-[11.5px] text-[#434954]">
                  <span className="font-semibold tracking-wide text-[#6c7380] uppercase">Relief Z</span>
                  <input
                    type="range"
                    min={1}
                    max={4.5}
                    step={0.1}
                    value={exaggeration}
                    onChange={(e) => setExaggeration(Number(e.target.value))}
                    className="h-1.5 w-20 cursor-pointer accent-[#141619]"
                  />
                  <span className="font-mono-tabular w-8 text-right font-semibold text-[#141619]">
                    {exaggeration.toFixed(1)}×
                  </span>
                </label>
              </div>

              {/* Compact Geological Composition Key Strip */}
              {composition && (
                <div
                  data-testid="subsurface-composition-key"
                  className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-b-[16px] border-t border-[rgba(20,22,25,0.06)] bg-[#f9f9f6] px-3 py-1.5 text-[11px] text-[#434954]"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-[3px] border border-black/15"
                      style={{ backgroundColor: composition.soilColorHex }}
                    />
                    <strong className="font-semibold text-[#141619]">Soil:</strong>
                    <span className="max-w-[175px] truncate">{composition.soilLabel}</span>
                  </span>

                  {composition.hasGroundwater && (
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-[3px] border border-black/15"
                        style={{ backgroundColor: composition.groundwater.waterColorHex }}
                      />
                      <strong className="font-semibold text-[#141619]">Water Table:</strong>
                      <span className="font-mono-tabular">{composition.groundwater.label}</span>
                    </span>
                  )}

                  {composition.hasAquifer && (
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-[3px] border border-black/15"
                        style={{ backgroundColor: composition.aquifer.colorHex }}
                      />
                      <strong className="font-semibold text-[#141619]">Aquifer:</strong>
                      <span className="max-w-[230px] truncate">{composition.aquifer.name}</span>
                    </span>
                  )}

                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <strong className="font-semibold text-[#141619]">
                      {composition.hasMajorMinerals ? 'Minerals:' : 'Subsurface Rock:'}
                    </strong>
                    {composition.minerals.map((m) => (
                      <span key={m.id} className="inline-flex items-center gap-1">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-[3px] border border-black/20"
                          style={{ backgroundColor: m.colorHex }}
                        />
                        <span>{m.shortLabel}</span>
                      </span>
                    ))}
                  </span>

                  <span className="ml-auto hidden text-[10.5px] text-[#6c7380] xl:inline">
                    Subsurface schematic (not to vertical scale)
                  </span>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
