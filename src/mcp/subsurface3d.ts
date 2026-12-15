import type { AreaProfile } from '../types/geo';
import {
  classifyDistrictAquifer,
  type AquiferArchetype,
} from './data/aquiferClass';
import { MH_DISTRICTS } from './data/mhDistricts';
import { MH_MINERAL_DEPOSITS, type MineralDepositSite } from './data/mhGeoAtlas';
import { haversineKm } from './geo';
import { clamp01 } from './spatialFields';
import type { ObjTriangleGroup, SolidTerrainMeshData, TerrainGridData } from './terrain3d';

export type { AquiferArchetype };

export type CompositionMode = 'cutaway' | 'solid' | 'xray' | 'exploded';

export type MineralGeometryKind = 'seam' | 'lens' | 'vein' | 'lode' | 'geode' | 'columnar';

/** Outer radius of the center Selected Site Beacon ring (0.24 torus radius + 0.032 tube). */
export const BEACON_OUTER_RADIUS = 0.272;

/** Minimum cutaway fraction guaranteeing the center beacon sits cleanly on solid terrain. */
export const MIN_SAFE_CUT_FRACTION = 0.56;

export interface MineralFormationSpec {
  id: string;
  name: string;
  shortLabel: string;
  category: 'major' | 'minor' | 'host';
  geometryKind: MineralGeometryKind;
  /** Normalized depth below top of schematic subsurface plinth (0 = plinth top, 1 = bottom y=0). */
  depthFrac: number;
  /** Thickness as a fraction of baseThickness. */
  thicknessFrac: number;
  /** Primary hex color for PBR material and legend swatch. */
  colorHex: string;
  /** Accent metallic/crystalline hex color. */
  accentHex: string;
  roughness: number;
  metalness: number;
  emissiveHex?: string;
  depositHint: string;
}

export interface StrataBandSpec {
  id: 'topsoil' | 'regolith' | 'aquifer' | 'mineral_host' | 'bedrock';
  label: string;
  sublabel: string;
  /** Top fraction from top of schematic plinth (0 = datum break, 1 = bottom of plinth). */
  topFrac: number;
  /** Bottom fraction from top of schematic plinth. */
  bottomFrac: number;
  colorHex: string;
  pattern: 'soil' | 'laterite' | 'alluvium' | 'fractured' | 'sedimentary' | 'crystalline' | 'basalt';
}

export interface SubsurfaceComposition {
  district: string;
  soilLabel: string;
  soilColorHex: string;
  /** Explicit flag indicating the subsurface block below the datum break is schematic (not to vertical scale). */
  isSchematicSubsurface: true;
  verticalScaleLabel: string;
  hasGroundwater: boolean;
  groundwater: {
    /** Exact measured depth in meters bgl when GSDA telemetry exists; null when unmeasured (never fabricated). */
    depthMbgl: number | null;
    isMeasured: boolean;
    /** Saturation 0..1 driven by rainfall & aquifer recharge. */
    saturation: number;
    /** Normalized vertical position inside schematic plinth (0 = bottom y=0, 1 = plinth top / datum break). */
    waterTablePlinthFrac: number;
    isSalineBelt: boolean;
    waterColorHex: string;
    label: string;
  };
  hasAquifer: boolean;
  aquifer: {
    name: string;
    archetype: AquiferArchetype;
    porosityLabel: string;
    /** Bottom & top normalized fractions within baseThickness (0 = bottom y=0, 1 = baseThickness). */
    bottomPlinthFrac: number;
    topPlinthFrac: number;
    colorHex: string;
    conduitColorHex: string;
  };
  hasMajorMinerals: boolean;
  mineralBelt: string;
  minerals: MineralFormationSpec[];
  bedrockLabel: string;
  bedrockColorHex: string;
  strataBands: StrataBandSpec[];
}

export interface CutawaySubsurfaceGeometryData {
  /** Top surface with the SE front corner (+X, +Z) cleanly removed. */
  cutTopPositions: Float32Array;
  cutTopUvs: Float32Array;
  cutTopIndices: Uint32Array;
  /** Outer skirt walls excluding the open SE cutaway faces (UV.x partitioned into 4 perimeter quarters [0..1]). */
  cutOuterWallPositions: Float32Array;
  cutOuterWallNormals: Float32Array;
  cutOuterWallUvs: Float32Array;
  /** Two interior cross-section walls facing +Z (UV.x in [0..0.5]) and +X (UV.x in [0.5..1.0]). */
  cutInnerWallPositions: Float32Array;
  cutInnerWallNormals: Float32Array;
  cutInnerWallUvs: Float32Array;
  /** L-shaped bottom cap covering ONLY the intact 3 quadrants at y = 0 (never overlaps SE cavity bedrockFloor). */
  cutBottomPositions: Float32Array;
  cutBottomNormals: Float32Array;
  cutBottomUvs: Float32Array;
  /** Watertight closed L-shaped cutaway manifold triangles (9 floats per tri) for STL/OBJ export. */
  cutawayWatertightTriangles: Float32Array;
  cutawayTriangleCount: number;
  /** Corner coordinates where cutaway notch begins (in world units). */
  cutWorldX: number;
  cutWorldZ: number;
  cutRowIndex: number;
  cutColIndex: number;
}

export interface ModeExportGeometry {
  mode: CompositionMode;
  modeLabel: string;
  triangles: Float32Array;
  groups: ObjTriangleGroup[];
  triangleCount: number;
  watertight: boolean;
}

/**
 * Single source of truth for mineral formation world-Y elevation inside the schematic plinth.
 * Shared identically by both the geological wall cross-section texture and the 3D mineral meshes.
 */
export function mineralWorldY(spec: MineralFormationSpec, baseThickness: number): number {
  return Math.max(0.28, Math.min(baseThickness - 0.18, baseThickness * (1 - spec.depthFrac)));
}

/**
 * Computes a safe cutaway fraction (>= 0.56) such that the quantized grid cutaway corner
 * (`cutWorldX`, `cutWorldZ`) always exceeds `BEACON_OUTER_RADIUS + clearance` so the center
 * site beacon sits completely on intact solid terrain with zero overhang.
 */
export function computeSafeCutFraction(
  worldSize: number,
  resolution: number,
  minCutFraction = MIN_SAFE_CUT_FRACTION
): number {
  const half = worldSize * 0.5;
  const minClearance = BEACON_OUTER_RADIUS + 0.08;
  const minRequiredFrac = Math.max(minCutFraction, (half + minClearance) / Math.max(0.1, worldSize));
  const clampedRes = Math.max(8, Math.round(resolution));
  const minIdx = Math.ceil((clampedRes - 1) * minRequiredFrac);
  const safeIdx = Math.max(4, Math.min(clampedRes - 5, minIdx));
  return safeIdx / (clampedRes - 1);
}

/**
 * Maps an outer-wall texture U coordinate ([0..1] across South, East, North, West quarters)
 * back to the exact world-space (x, z) point on the perimeter of the terrain block.
 */
export function outerWallCoordAtU(uRaw: number, worldSize: number): { x: number; z: number } {
  const u = clamp01(uRaw);
  const half = worldSize * 0.5;
  if (u <= 0.25) {
    // South wall: West (-half) -> East (+half) at z = +half
    const t = u / 0.25;
    return { x: -half + t * worldSize, z: half };
  }
  if (u <= 0.5) {
    // East wall: South (+half) -> North (-half) at x = +half
    const t = (u - 0.25) / 0.25;
    return { x: half, z: half - t * worldSize };
  }
  if (u <= 0.75) {
    // North wall: East (+half) -> West (-half) at z = -half
    const t = (u - 0.5) / 0.25;
    return { x: half - t * worldSize, z: -half };
  }
  // West wall: North (-half) -> South (+half) at x = -half
  const t = (u - 0.75) / 0.25;
  return { x: -half, z: -half + t * worldSize };
}

/**
 * Maps an interior cutaway wall texture U coordinate ([0..0.5] Z-cut wall, [0.5..1.0] X-cut wall)
 * back to the exact world-space (x, z) point along the interior cross-section planes.
 */
export function innerWallCoordAtU(
  uRaw: number,
  worldSize: number,
  cutWorldX: number,
  cutWorldZ: number
): { x: number; z: number } {
  const u = clamp01(uRaw);
  const half = worldSize * 0.5;
  if (u <= 0.5) {
    // Interior Z-cut wall (z = cutWorldZ, x from cutWorldX -> +half)
    const t = u / 0.5;
    return { x: cutWorldX + t * (half - cutWorldX), z: cutWorldZ };
  }
  // Interior X-cut wall (x = cutWorldX, z from +half -> cutWorldZ)
  const t = (u - 0.5) / 0.5;
  return { x: cutWorldX, z: half - t * (half - cutWorldZ) };
}

/**
 * Computes the monitoring piezometer well position strictly inside intact solid rock
 * (x < cutWorldX && z < cutWorldZ in cutaway mode) anchored flush to `groundHeightAt(x, z)`.
 */
export function computePiezometerPosition(
  mesh: SolidTerrainMeshData,
  composition: SubsurfaceComposition,
  cutWorldX: number,
  cutWorldZ: number,
  mode: CompositionMode
): { x: number; z: number; surfaceY: number; waterTableY: number } {
  const half = mesh.worldSize * 0.5;
  const margin = 0.65;
  let x: number;
  let z: number;

  if (mode === 'cutaway') {
    // Strictly inside intact solid rock just NW of the interior cutaway corner (never in removed SE cavity)
    x = Math.max(-half + margin, Math.min(cutWorldX - 0.55, cutWorldX - 0.45));
    z = Math.max(-half + margin, Math.min(cutWorldZ - 0.55, cutWorldZ - 0.45));
  } else {
    x = Math.min(half - margin, 2.0);
    z = Math.min(half - margin, 2.0);
  }

  return {
    x,
    z,
    surfaceY: mesh.groundHeightAt(x, z),
    waterTableY: evaluateWaterTableY(x, z, mesh, composition),
  };
}

function classifySoilColor(soilClass: string): string {
  const s = soilClass.toLowerCase();
  if (s.includes('laterit')) return '#9d4d34';
  if (s.includes('deep black') || s.includes('vertisol') || s.includes('cotton')) return '#38322e';
  if (s.includes('medium black') || s.includes('regur')) return '#4c433b';
  if (s.includes('yellow') || s.includes('eastern')) return '#9f7646';
  if (s.includes('coastal') || s.includes('alluv')) return '#866c50';
  return '#6e523c';
}

const FORMATION_TO_COMMODITIES: Record<string, Array<MineralDepositSite['commodity']>> = {
  coal: ['Coal'],
  iron_ore: ['Iron Ore'],
  manganese: ['Manganese'],
  bauxite: ['Bauxite'],
  limestone: ['Limestone', 'Dolomite'],
  silica_sand: ['Silica Sand'],
  chromite: ['Chromite'],
  kyanite: ['Kyanite'],
  copper_gold: ['Copper'],
  zeolite: ['Zeolite'],
};

/**
 * Tests whether any real documented DGM/IBM/GSI deposit footprint in `MH_MINERAL_DEPOSITS`
 * matching `formationId` intersects the active geographic bounding box `bounds`.
 */
export function doesMineralFootprintIntersectBounds(
  formationId: string,
  bounds: { south: number; west: number; north: number; east: number }
): boolean {
  const commodities = FORMATION_TO_COMMODITIES[formationId];
  if (!commodities) {
    // Host rock or non-atlas minor formations are not constrained by point deposit circles
    return formationId === 'deccan_basalt' || formationId === 'laterite_cap';
  }
  const south = Math.min(bounds.south, bounds.north);
  const north = Math.max(bounds.south, bounds.north);
  const west = Math.min(bounds.west, bounds.east);
  const east = Math.max(bounds.west, bounds.east);

  for (const site of MH_MINERAL_DEPOSITS) {
    if (!commodities.includes(site.commodity)) continue;
    // Closest point on bbox to deposit center
    const nearLat = Math.max(south, Math.min(north, site.lat));
    const nearLon = Math.max(west, Math.min(east, site.lon));
    const distKm = haversineKm(site.lat, site.lon, nearLat, nearLon);
    if (distKm <= site.radiusKm) {
      return true;
    }
  }
  return false;
}

function buildHostRockFallbacks(
  mineralsList: string[],
  primaryDeposit: string
): MineralFormationSpec[] {
  const joined = mineralsList.join(' | ').toLowerCase();
  const fallbacks: MineralFormationSpec[] = [];
  if (joined.includes('laterite')) {
    fallbacks.push({
      id: 'laterite_cap',
      name: 'Plateau Laterite Capping',
      shortLabel: 'Laterite Cap',
      category: 'minor',
      geometryKind: 'lens',
      depthFrac: 0.26,
      thicknessFrac: 0.1,
      colorHex: '#a34a2e',
      accentHex: '#d97757',
      roughness: 0.78,
      metalness: 0.08,
      depositHint: primaryDeposit,
    });
  }
  fallbacks.push({
    id: 'deccan_basalt',
    name: 'Columnar Deccan Trap Basalt',
    shortLabel: 'Deccan Basalt',
    category: 'host',
    geometryKind: 'columnar',
    depthFrac: 0.68,
    thicknessFrac: 0.16,
    colorHex: '#4b4e57',
    accentHex: '#717684',
    roughness: 0.72,
    metalness: 0.16,
    depositHint: 'Deccan basalt host rock (no mapped major ore footprint inside this bounding box)',
  });
  return fallbacks;
}

function parseMineralFormations(
  mineralsList: string[],
  majorDeposits: string[],
  belt: string,
  bounds?: { south: number; west: number; north: number; east: number } | null
): { formations: MineralFormationSpec[]; hasMajorMinerals: boolean } {
  const depositsJoined = majorDeposits.join(' | ').toLowerCase();
  const noMajorFlag =
    depositsJoined.includes('no major metallic') ||
    depositsJoined.includes('no active major') ||
    depositsJoined.includes('no commercial extraction');

  const formations: MineralFormationSpec[] = [];
  const pushUnique = (spec: MineralFormationSpec) => {
    if (!formations.some((f) => f.id === spec.id)) {
      formations.push(spec);
    }
  };

  const primaryDeposit = majorDeposits[0] ?? belt;

  for (const rawItem of mineralsList) {
    const item = rawItem.toLowerCase();
    const isMinor = item.includes('minor') || item.includes('kankar') || item.includes('specimen');

    if (item.includes('coal')) {
      pushUnique({
        id: 'coal',
        name: isMinor ? 'Minor Gondwana Coal Fringe' : 'Gondwana Coal Seams',
        shortLabel: 'Coal Seam',
        category: isMinor ? 'minor' : 'major',
        geometryKind: 'seam',
        depthFrac: 0.62,
        thicknessFrac: 0.11,
        colorHex: '#1b1d22',
        accentHex: '#4b5563',
        roughness: 0.34,
        metalness: 0.32,
        depositHint: primaryDeposit,
      });
    } else if (item.includes('iron ore') || item.includes('hematite')) {
      pushUnique({
        id: 'iron_ore',
        name: isMinor ? 'Minor Lateritic Ironstone' : 'Hematite Iron Ore Lode',
        shortLabel: 'Iron Ore',
        category: isMinor ? 'minor' : 'major',
        geometryKind: 'lode',
        depthFrac: 0.68,
        thicknessFrac: 0.14,
        colorHex: '#8c2320',
        accentHex: '#c84b31',
        roughness: 0.36,
        metalness: 0.72,
        emissiveHex: '#3a0d0b',
        depositHint: primaryDeposit,
      });
    } else if (item.includes('manganese')) {
      pushUnique({
        id: 'manganese',
        name: 'Sausar Manganese Ore Vein',
        shortLabel: 'Manganese',
        category: isMinor ? 'minor' : 'major',
        geometryKind: 'vein',
        depthFrac: 0.72,
        thicknessFrac: 0.12,
        colorHex: '#4c3575',
        accentHex: '#8b5cf6',
        roughness: 0.28,
        metalness: 0.82,
        emissiveHex: '#23143d',
        depositHint: primaryDeposit,
      });
    } else if (item.includes('bauxite')) {
      pushUnique({
        id: 'bauxite',
        name: isMinor ? 'Minor Bauxite Pockets' : 'Plateau Bauxite Cap Lens',
        shortLabel: 'Bauxite',
        category: isMinor ? 'minor' : 'major',
        geometryKind: 'lens',
        depthFrac: 0.24,
        thicknessFrac: 0.11,
        colorHex: '#c4581c',
        accentHex: '#f59e0b',
        roughness: 0.68,
        metalness: 0.12,
        depositHint: primaryDeposit,
      });
    } else if (item.includes('limestone') || item.includes('dolomite')) {
      pushUnique({
        id: 'limestone',
        name: item.includes('dolomite') ? 'Vindhyan Limestone & Dolomite Bed' : 'Penganga Limestone Stratum',
        shortLabel: 'Limestone',
        category: isMinor ? 'minor' : 'major',
        geometryKind: 'seam',
        depthFrac: 0.52,
        thicknessFrac: 0.11,
        colorHex: '#d6cfb8',
        accentHex: '#f1ece0',
        roughness: 0.76,
        metalness: 0.04,
        depositHint: primaryDeposit,
      });
    } else if (item.includes('silica sand') || item.includes('ilmenite')) {
      pushUnique({
        id: 'silica_sand',
        name: item.includes('ilmenite') ? 'Silica Sand & Ilmenite Horizon' : 'Foundry Silica Sand Lens',
        shortLabel: 'Silica / Ilmenite',
        category: isMinor ? 'minor' : 'major',
        geometryKind: 'lens',
        depthFrac: 0.3,
        thicknessFrac: 0.09,
        colorHex: '#dfbf78',
        accentHex: '#334155',
        roughness: 0.52,
        metalness: 0.22,
        depositHint: primaryDeposit,
      });
    } else if (item.includes('chromite')) {
      pushUnique({
        id: 'chromite',
        name: 'Chromite Ultramafic Pod',
        shortLabel: 'Chromite',
        category: isMinor ? 'minor' : 'major',
        geometryKind: 'lode',
        depthFrac: 0.78,
        thicknessFrac: 0.1,
        colorHex: '#3f5a36',
        accentHex: '#84cc16',
        roughness: 0.3,
        metalness: 0.76,
        depositHint: primaryDeposit,
      });
    } else if (item.includes('kyanite') || item.includes('sillimanite')) {
      pushUnique({
        id: 'kyanite',
        name: 'Kyanite-Sillimanite Schist Belt',
        shortLabel: 'Kyanite',
        category: isMinor ? 'minor' : 'major',
        geometryKind: 'vein',
        depthFrac: 0.64,
        thicknessFrac: 0.09,
        colorHex: '#2563eb',
        accentHex: '#93c5fd',
        roughness: 0.26,
        metalness: 0.35,
        emissiveHex: '#102963',
        depositHint: primaryDeposit,
      });
    } else if (item.includes('copper') || item.includes('gold')) {
      pushUnique({
        id: 'copper_gold',
        name: item.includes('copper') ? 'Copper-Sulfide Quartz Vein' : 'Auriferous Quartz Vein',
        shortLabel: item.includes('copper') ? 'Copper Vein' : 'Gold-Quartz',
        category: isMinor ? 'minor' : 'major',
        geometryKind: 'vein',
        depthFrac: 0.76,
        thicknessFrac: 0.08,
        colorHex: '#0f766e',
        accentHex: '#f59e0b',
        roughness: 0.24,
        metalness: 0.85,
        emissiveHex: '#0a3d38',
        depositHint: primaryDeposit,
      });
    } else if (item.includes('fluorite') || item.includes('barytes')) {
      pushUnique({
        id: 'fluorite',
        name: 'Fluorite & Barytes Veinlets',
        shortLabel: 'Fluorite',
        category: isMinor ? 'minor' : 'major',
        geometryKind: 'geode',
        depthFrac: 0.74,
        thicknessFrac: 0.08,
        colorHex: '#7c3aed',
        accentHex: '#c4b5fd',
        roughness: 0.22,
        metalness: 0.25,
        depositHint: primaryDeposit,
      });
    } else if (item.includes('zeolite') || item.includes('agate') || item.includes('chalcedony')) {
      pushUnique({
        id: 'zeolite',
        name: 'Basalt Cavity Zeolite Geodes',
        shortLabel: 'Zeolites',
        category: 'minor',
        geometryKind: 'geode',
        depthFrac: 0.56,
        thicknessFrac: 0.09,
        colorHex: '#9f8ec9',
        accentHex: '#e9d5ff',
        roughness: 0.28,
        metalness: 0.16,
        depositHint: 'Secondary hydrothermal mineral cavities in Deccan Trap flows',
      });
    }
  }

  // Filter non-host mineral formations to only those whose real MH_MINERAL_DEPOSITS footprint intersects grid.bounds
  let filtered = formations;
  if (bounds) {
    filtered = formations.filter(
      (f) => f.category === 'host' || doesMineralFootprintIntersectBounds(f.id, bounds)
    );
  }

  if (filtered.length === 0) {
    filtered = buildHostRockFallbacks(mineralsList, primaryDeposit);
  }

  const topFormations = filtered.slice(0, 3);
  const hasMajorMinerals =
    !noMajorFlag && topFormations.some((f) => f.category === 'major');

  return { formations: topFormations, hasMajorMinerals };
}

/**
 * Derives a scientifically grounded 3D geological & hydrogeological subsurface composition
 * from the active AreaProfile (groundwater/aquifer, minerals, soil, rainfall) and optional DEM grid.
 *
 * Scientific honesty rules:
 * - Never fabricates a numeric water-table depth (`depthMbgl`) when GSDA well telemetry is null.
 * - Filters non-host mineral formations against real `MH_MINERAL_DEPOSITS` footprints when `grid.bounds` is provided.
 * - Explicitly marks the subsurface plinth below the datum break as schematic (not to vertical scale).
 */
export function deriveSubsurfaceComposition(
  profile: AreaProfile,
  grid?: TerrainGridData | null
): SubsurfaceComposition {
  const district = profile.place.district || grid?.center.district || 'Maharashtra';
  const gw = profile.layers.groundwater.value;
  const min = profile.layers.minerals.value;
  const soil = profile.layers.soil.value;
  const rain = profile.layers.rainfall.value;

  const soilLabel = soil?.inferred_class ?? 'Deccan Plateau Loam';
  const soilColorHex = classifySoilColor(soilLabel);

  const aquiferName = gw?.aquifer ?? 'Deccan Basalt Fractured Shallow Aquifer';
  const hasAquifer = Boolean(gw && aquiferName.trim().length > 0);
  const matchedDistrict =
    MH_DISTRICTS.find(
      (d) =>
        d.id === profile.district_summary?.district_id ||
        d.name.toLowerCase() === district.toLowerCase()
    ) ?? null;
  const agroZone =
    profile.layers.crops.value?.agro_climatic_zone ?? matchedDistrict?.agro_zone ?? '';
  const aqClass = classifyDistrictAquifer(aquiferName, agroZone);
  const archetype = aqClass.archetype;
  const isSalineBelt = aqClass.isSalineBelt;

  const annualRainMm = rain?.annual_mm ?? 950;
  const rawMeasuredDepth = gw?.water_level_mbgl;
  const isMeasured =
    typeof rawMeasuredDepth === 'number' && Number.isFinite(rawMeasuredDepth);

  // Never synthesize a fake numeric depthMbgl when GSDA live well telemetry is unavailable
  const depthMbgl: number | null = isMeasured
    ? Math.max(0.5, Math.min(80, Math.round(rawMeasuredDepth * 10) / 10))
    : null;

  const saturation = clamp01(
    (archetype === 'alluvial'
      ? 0.78
      : archetype === 'laterite'
        ? 0.8
        : archetype === 'gondwana_sedimentary'
          ? 0.74
          : 0.6) *
      0.55 +
      clamp01((annualRainMm - 400) / 2200) * 0.45
  );

  // Plinth normalized height (0 = bottom y=0, 1 = datum break / top of schematic subsurface block).
  // When unmeasured, position at a schematic archetype band rather than inventing a numeric depth.
  const schematicWaterFrac =
    archetype === 'laterite'
      ? 0.72
      : archetype === 'alluvial'
        ? 0.66
        : archetype === 'gondwana_sedimentary'
          ? 0.6
          : archetype === 'crystalline'
            ? 0.56
            : 0.54;

  const waterTablePlinthFrac =
    depthMbgl !== null
      ? clamp01(0.8 - ((depthMbgl - 3) / 26) * 0.34)
      : schematicWaterFrac;

  const aquiferThicknessFrac =
    archetype === 'alluvial'
      ? 0.28
      : archetype === 'gondwana_sedimentary'
        ? 0.26
        : archetype === 'laterite'
          ? 0.22
          : archetype === 'fractured_basalt'
            ? 0.22
            : 0.18;

  const aquiferTopPlinthFrac = waterTablePlinthFrac;
  const aquiferBottomPlinthFrac = Math.max(0.18, aquiferTopPlinthFrac - aquiferThicknessFrac);

  const porosityLabel =
    archetype === 'alluvial'
      ? isSalineBelt
        ? 'Quaternary Sand-Gravel (Saline Zone)'
        : 'High-Porosity Quaternary Alluvium'
      : archetype === 'laterite'
        ? 'Porous Cavernous Laterite Aquifer'
        : archetype === 'gondwana_sedimentary'
          ? 'Confined Gondwana Sandstone / Karst'
          : archetype === 'crystalline'
            ? 'Weathered Saprolite & Fracture Zone'
            : 'Vesicular & Jointed Basalt Flow Contacts';

  const waterColorHex = isSalineBelt ? '#0891b2' : '#0ea5e9';
  const aquiferColorHex = isSalineBelt ? '#155e75' : '#0369a1';
  const conduitColorHex = isSalineBelt ? '#22d3ee' : '#38bdf8';

  const mineralBelt = min?.belt ?? 'Deccan Trap Basalt Plateau';
  const { formations, hasMajorMinerals } = parseMineralFormations(
    min?.minerals ?? [],
    min?.major_deposits ?? [],
    mineralBelt,
    grid?.bounds ?? null
  );

  const isCrystallineBasement =
    archetype === 'crystalline' ||
    mineralBelt.toLowerCase().includes('crystalline') ||
    mineralBelt.toLowerCase().includes('sakoli') ||
    mineralBelt.toLowerCase().includes('precambrian') ||
    mineralBelt.toLowerCase().includes('granit');

  const bedrockLabel = isCrystallineBasement
    ? 'Archaean Crystalline Granite-Gneiss'
    : archetype === 'gondwana_sedimentary'
      ? 'Gondwana / Proterozoic Basement'
      : 'Massive Deccan Trap Basalt';
  const bedrockColorHex = isCrystallineBasement ? '#4d4147' : '#2e3036';

  const wtFromTop = 1 - waterTablePlinthFrac;
  const aqBotFromTop = 1 - aquiferBottomPlinthFrac;

  const strataBands: StrataBandSpec[] = [
    {
      id: 'topsoil',
      label: 'Surface Soil',
      sublabel: soilLabel,
      topFrac: 0,
      bottomFrac: Math.min(0.16, wtFromTop * 0.55),
      colorHex: soilColorHex,
      pattern: archetype === 'laterite' ? 'laterite' : 'soil',
    },
    {
      id: 'regolith',
      label:
        archetype === 'alluvial'
          ? 'Vadose Alluvium'
          : archetype === 'laterite'
            ? 'Lateritic Crust'
            : 'Weathered Regolith',
      sublabel: 'Unsaturated percolation zone (schematic)',
      topFrac: Math.min(0.16, wtFromTop * 0.55),
      bottomFrac: wtFromTop,
      colorHex:
        archetype === 'laterite' ? '#8c4c34' : archetype === 'alluvial' ? '#8e7c61' : '#655c54',
      pattern:
        archetype === 'alluvial' ? 'alluvium' : archetype === 'laterite' ? 'laterite' : 'fractured',
    },
    {
      id: 'aquifer',
      label: 'Aquifer & Water Table',
      sublabel: aquiferName,
      topFrac: wtFromTop,
      bottomFrac: aqBotFromTop,
      colorHex: aquiferColorHex,
      pattern:
        archetype === 'alluvial'
          ? 'alluvium'
          : archetype === 'gondwana_sedimentary'
            ? 'sedimentary'
            : 'fractured',
    },
    {
      id: 'mineral_host',
      label: hasMajorMinerals
        ? `Mineral Horizon (${formations[0]?.shortLabel ?? 'Ore'})`
        : 'Basalt Flow Zone',
      sublabel: mineralBelt,
      topFrac: aqBotFromTop,
      bottomFrac: Math.min(0.84, Math.max(aqBotFromTop + 0.18, 0.78)),
      colorHex: hasMajorMinerals ? '#4c4643' : '#43454c',
      pattern:
        archetype === 'gondwana_sedimentary'
          ? 'sedimentary'
          : isCrystallineBasement
            ? 'crystalline'
            : 'basalt',
    },
    {
      id: 'bedrock',
      label: 'Deep Bedrock',
      sublabel: bedrockLabel,
      topFrac: Math.min(0.84, Math.max(aqBotFromTop + 0.18, 0.78)),
      bottomFrac: 1.0,
      colorHex: bedrockColorHex,
      pattern: isCrystallineBasement ? 'crystalline' : 'basalt',
    },
  ];

  return {
    district,
    soilLabel,
    soilColorHex,
    isSchematicSubsurface: true,
    verticalScaleLabel: 'Schematic Stratigraphy (Not to Vertical Scale)',
    hasGroundwater: hasAquifer,
    groundwater: {
      depthMbgl,
      isMeasured,
      saturation: Math.round(saturation * 100) / 100,
      waterTablePlinthFrac,
      isSalineBelt,
      waterColorHex,
      label:
        depthMbgl !== null
          ? `${depthMbgl.toFixed(1)} m bgl (measured)`
          : 'Depth: not measured (schematic)',
    },
    hasAquifer,
    aquifer: {
      name: aquiferName,
      archetype,
      porosityLabel,
      bottomPlinthFrac: aquiferBottomPlinthFrac,
      topPlinthFrac: aquiferTopPlinthFrac,
      colorHex: aquiferColorHex,
      conduitColorHex,
    },
    hasMajorMinerals,
    mineralBelt,
    minerals: formations,
    bedrockLabel,
    bedrockColorHex,
    strataBands,
  };
}

/**
 * Evaluates the deterministic relief-coupled 3D water-table Y coordinate at world (x, z).
 * Strictly zero procedural noise (`fbm2D` removed): mirrors real DEM topography while
 * remaining bounded below the local ground surface and above the plinth floor.
 */
export function evaluateWaterTableY(
  x: number,
  z: number,
  mesh: SolidTerrainMeshData,
  composition: SubsurfaceComposition
): number {
  const surfaceY = mesh.groundHeightAt(x, z);
  const plinthWaterBase = mesh.baseThickness * composition.groundwater.waterTablePlinthFrac;

  // Water table gently mirrors real topographic relief (no procedural noise)
  const localReliefAboveMin = Math.max(0, surfaceY - mesh.baseThickness);
  const topoFollow = localReliefAboveMin * 0.22;

  const rawY = plinthWaterBase + topoFollow;
  const minAllowed = Math.max(0.28, mesh.baseThickness * 0.25);
  const maxAllowed = surfaceY - 0.14;
  return Math.max(minAllowed, Math.min(maxAllowed, rawY));
}

/**
 * Builds the 3/4 Corner-Cutaway Terrain Block geometry:
 * - Removes the SE quadrant (r >= cutRow && c >= cutCol) using a beacon-safe cutFraction (>= 0.56).
 * - Builds an L-shaped bottom cap covering ONLY the intact 3 quadrants (eliminates Z-fighting with SE cavity bedrockFloor).
 * - Maps outer wall UVs across 4 quarters [0..0.25..0.50..0.75..1.0] and inner wall UVs across [0..0.5, 0.5..1.0]
 *   so per-column water-table rendering matches `evaluateWaterTableY` seamlessly.
 * - Assembles a watertight closed L-shaped manifold triangle list for Cutaway STL/OBJ export.
 */
export function buildCutawayTerrainGeometry(
  mesh: SolidTerrainMeshData,
  cutFraction?: number
): CutawaySubsurfaceGeometryData {
  const res = mesh.resolution;
  const half = mesh.worldSize * 0.5;
  const effectiveCutFraction =
    cutFraction !== undefined
      ? Math.max(0.2, Math.min(0.85, cutFraction))
      : computeSafeCutFraction(mesh.worldSize, res);

  const cutCol = Math.max(4, Math.min(res - 5, Math.round((res - 1) * effectiveCutFraction)));
  const cutRow = Math.max(4, Math.min(res - 5, Math.round((res - 1) * effectiveCutFraction)));

  const cutWorldX = -half + (cutCol / (res - 1)) * mesh.worldSize;
  const cutWorldZ = -half + (cutRow / (res - 1)) * mesh.worldSize;

  const getTopVertex = (r: number, c: number): [number, number, number] => {
    const i = (r * res + c) * 3;
    return [mesh.topPositions[i], mesh.topPositions[i + 1], mesh.topPositions[i + 2]];
  };

  // 1. L-shaped Top Surface & L-shaped Bottom Cap (strictly excluding r >= cutRow && c >= cutCol)
  const indices: number[] = [];
  const botPos: number[] = [];
  const botNorm: number[] = [];
  const botUv: number[] = [];

  for (let r = 0; r < res - 1; r++) {
    for (let c = 0; c < res - 1; c++) {
      if (r >= cutRow && c >= cutCol) continue;
      const v00 = r * res + c;
      const v10 = (r + 1) * res + c;
      const v11 = (r + 1) * res + (c + 1);
      const v01 = r * res + (c + 1);
      indices.push(v00, v10, v11, v00, v11, v01);

      // L-shaped bottom cap cell at y = 0 with outward normal (0, -1, 0)
      const [x00, , z00] = getTopVertex(r, c);
      const [x10, , z10] = getTopVertex(r + 1, c);
      const [x11, , z11] = getTopVertex(r + 1, c + 1);
      const [x01, , z01] = getTopVertex(r, c + 1);

      const bottomTriVerts: Array<[number, number]> = [
        [x00, z00], [x11, z11], [x10, z10],
        [x00, z00], [x01, z01], [x11, z11],
      ];
      for (const [bx, bz] of bottomTriVerts) {
        botPos.push(bx, 0, bz);
        botNorm.push(0, -1, 0);
        botUv.push(bx / mesh.worldSize + 0.5, bz / mesh.worldSize + 0.5);
      }
    }
  }

  const maxTopY = Math.max(0.01, mesh.baseThickness + mesh.targetReliefY);

  const pushWallQuad = (
    posArr: number[],
    normArr: number[],
    uvArr: number[],
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    nx: number,
    ny: number,
    nz: number,
    s0: number,
    s1: number
  ) => {
    const topVa = Math.min(1, ay / maxTopY);
    const topVb = Math.min(1, by / maxTopY);
    const verts: Array<[number, number, number, number, number]> = [
      [ax, ay, az, s0, topVa],
      [ax, 0, az, s0, 0],
      [bx, 0, bz, s1, 0],

      [ax, ay, az, s0, topVa],
      [bx, 0, bz, s1, 0],
      [bx, by, bz, s1, topVb],
    ];
    for (const [vx, vy, vz, uCoord, vCoord] of verts) {
      posArr.push(vx, vy, vz);
      normArr.push(nx, ny, nz);
      uvArr.push(uCoord, vCoord);
    }
  };

  // 2. Outer walls partitioned across [0..0.25 South, 0.25..0.50 East, 0.50..0.75 North, 0.75..1.00 West]
  const outerPos: number[] = [];
  const outerNorm: number[] = [];
  const outerUv: number[] = [];

  // Partial South wall (z = +half, c: 0..cutCol-1, normal +Z): u in [0, 0.25]
  for (let c = 0; c < cutCol; c++) {
    const [ax, ay, az] = getTopVertex(res - 1, c);
    const [bx, by, bz] = getTopVertex(res - 1, c + 1);
    pushWallQuad(
      outerPos, outerNorm, outerUv,
      ax, ay, az, bx, by, bz, 0, 0, 1,
      (c / (res - 1)) * 0.25,
      ((c + 1) / (res - 1)) * 0.25
    );
  }

  // Partial East wall (x = +half, r: cutRow down to 1, normal +X): u in [0.25, 0.50]
  for (let r = cutRow; r > 0; r--) {
    const [ax, ay, az] = getTopVertex(r, res - 1);
    const [bx, by, bz] = getTopVertex(r - 1, res - 1);
    pushWallQuad(
      outerPos, outerNorm, outerUv,
      ax, ay, az, bx, by, bz, 1, 0, 0,
      0.25 + ((res - 1 - r) / (res - 1)) * 0.25,
      0.25 + ((res - r) / (res - 1)) * 0.25
    );
  }

  // Full North wall (z = -half, normal -Z): u in [0.50, 0.75]
  for (let c = res - 1; c > 0; c--) {
    const [ax, ay, az] = getTopVertex(0, c);
    const [bx, by, bz] = getTopVertex(0, c - 1);
    pushWallQuad(
      outerPos, outerNorm, outerUv,
      ax, ay, az, bx, by, bz, 0, 0, -1,
      0.5 + ((res - 1 - c) / (res - 1)) * 0.25,
      0.5 + ((res - c) / (res - 1)) * 0.25
    );
  }

  // Full West wall (x = -half, normal -X): u in [0.75, 1.00]
  for (let r = 0; r < res - 1; r++) {
    const [ax, ay, az] = getTopVertex(r, 0);
    const [bx, by, bz] = getTopVertex(r + 1, 0);
    pushWallQuad(
      outerPos, outerNorm, outerUv,
      ax, ay, az, bx, by, bz, -1, 0, 0,
      0.75 + (r / (res - 1)) * 0.25,
      0.75 + ((r + 1) / (res - 1)) * 0.25
    );
  }

  // 3. Two Interior Geological Cross-Section Walls facing the camera (+Z in [0..0.5], +X in [0.5..1.0])
  const innerPos: number[] = [];
  const innerNorm: number[] = [];
  const innerUv: number[] = [];

  const zWallCols = Math.max(1, res - 1 - cutCol);
  for (let c = cutCol; c < res - 1; c++) {
    const [ax, ay, az] = getTopVertex(cutRow, c);
    const [bx, by, bz] = getTopVertex(cutRow, c + 1);
    pushWallQuad(
      innerPos, innerNorm, innerUv,
      ax, ay, az, bx, by, bz, 0, 0, 1,
      ((c - cutCol) / zWallCols) * 0.5,
      ((c + 1 - cutCol) / zWallCols) * 0.5
    );
  }

  const xWallRows = Math.max(1, res - 1 - cutRow);
  for (let r = res - 1; r > cutRow; r--) {
    const [ax, ay, az] = getTopVertex(r, cutCol);
    const [bx, by, bz] = getTopVertex(r - 1, cutCol);
    pushWallQuad(
      innerPos, innerNorm, innerUv,
      ax, ay, az, bx, by, bz, 1, 0, 0,
      0.5 + ((res - 1 - r) / xWallRows) * 0.5,
      0.5 + ((res - r) / xWallRows) * 0.5
    );
  }

  const cutTopIndices = new Uint32Array(indices);
  const cutOuterWallPositions = new Float32Array(outerPos);
  const cutOuterWallNormals = new Float32Array(outerNorm);
  const cutOuterWallUvs = new Float32Array(outerUv);
  const cutInnerWallPositions = new Float32Array(innerPos);
  const cutInnerWallNormals = new Float32Array(innerNorm);
  const cutInnerWallUvs = new Float32Array(innerUv);
  const cutBottomPositions = new Float32Array(botPos);
  const cutBottomNormals = new Float32Array(botNorm);
  const cutBottomUvs = new Float32Array(botUv);

  // 4. Unified Watertight L-Shaped Cutaway Manifold Triangles (top + outer walls + inner walls + L-bottom)
  const cutTopTriCount = cutTopIndices.length / 3;
  const outerTriCount = cutOuterWallPositions.length / 9;
  const innerTriCount = cutInnerWallPositions.length / 9;
  const botTriCount = cutBottomPositions.length / 9;
  const cutawayTriangleCount = cutTopTriCount + outerTriCount + innerTriCount + botTriCount;
  const cutawayWatertightTriangles = new Float32Array(cutawayTriangleCount * 9);

  let wt = 0;
  for (let i = 0; i < cutTopIndices.length; i += 3) {
    const a = cutTopIndices[i] * 3;
    const b = cutTopIndices[i + 1] * 3;
    const c = cutTopIndices[i + 2] * 3;
    cutawayWatertightTriangles[wt++] = mesh.topPositions[a];
    cutawayWatertightTriangles[wt++] = mesh.topPositions[a + 1];
    cutawayWatertightTriangles[wt++] = mesh.topPositions[a + 2];
    cutawayWatertightTriangles[wt++] = mesh.topPositions[b];
    cutawayWatertightTriangles[wt++] = mesh.topPositions[b + 1];
    cutawayWatertightTriangles[wt++] = mesh.topPositions[b + 2];
    cutawayWatertightTriangles[wt++] = mesh.topPositions[c];
    cutawayWatertightTriangles[wt++] = mesh.topPositions[c + 1];
    cutawayWatertightTriangles[wt++] = mesh.topPositions[c + 2];
  }
  cutawayWatertightTriangles.set(cutOuterWallPositions, wt);
  wt += cutOuterWallPositions.length;
  cutawayWatertightTriangles.set(cutInnerWallPositions, wt);
  wt += cutInnerWallPositions.length;
  cutawayWatertightTriangles.set(cutBottomPositions, wt);

  return {
    cutTopPositions: mesh.topPositions,
    cutTopUvs: mesh.topUvs,
    cutTopIndices,
    cutOuterWallPositions,
    cutOuterWallNormals,
    cutOuterWallUvs,
    cutInnerWallPositions,
    cutInnerWallNormals,
    cutInnerWallUvs,
    cutBottomPositions,
    cutBottomNormals,
    cutBottomUvs,
    cutawayWatertightTriangles,
    cutawayTriangleCount,
    cutWorldX,
    cutWorldZ,
    cutRowIndex: cutRow,
    cutColIndex: cutCol,
  };
}

/** Builds a closed outward-CCW box triangle array (12 triangles = 108 floats) for Exploded plates. */
function buildClosedBoxTriangles(
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number
): Float32Array {
  const out: number[] = [];
  const quad = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number
  ) => {
    out.push(
      ax, ay, az, bx, by, bz, cx, cy, cz,
      ax, ay, az, cx, cy, cz, dx, dy, dz
    );
  };
  // +Y top
  quad(x0, y1, z0, x0, y1, z1, x1, y1, z1, x1, y1, z0);
  // -Y bottom
  quad(x0, y0, z0, x1, y0, z0, x1, y0, z1, x0, y0, z1);
  // +Z south
  quad(x0, y1, z1, x0, y0, z1, x1, y0, z1, x1, y1, z1);
  // -Z north
  quad(x1, y1, z0, x1, y0, z0, x0, y0, z0, x0, y1, z0);
  // +X east
  quad(x1, y1, z1, x1, y0, z1, x1, y0, z0, x1, y1, z0);
  // -X west
  quad(x0, y1, z0, x0, y0, z0, x0, y0, z1, x0, y1, z1);
  return new Float32Array(out);
}

/**
 * Builds mode-aware watertight triangle geometry & named OBJ groups matching what is displayed:
 * - 'solid' / 'xray': full watertight terrain block
 * - 'cutaway': watertight L-shaped cutaway manifold (excluding the removed SE quadrant)
 * - 'exploded': separated watertight stratigraphic plates (bedrock plate, subsurface plate, lifted terrain relief plate)
 */
export function buildExportGeometryForMode(
  mesh: SolidTerrainMeshData,
  mode: CompositionMode,
  cutFraction?: number
): ModeExportGeometry {
  if (mode === 'cutaway') {
    const cut = buildCutawayTerrainGeometry(mesh, cutFraction);
    const topTris = new Float32Array(cut.cutTopIndices.length * 3);
    let ti = 0;
    for (let i = 0; i < cut.cutTopIndices.length; i += 3) {
      const a = cut.cutTopIndices[i] * 3;
      const b = cut.cutTopIndices[i + 1] * 3;
      const c = cut.cutTopIndices[i + 2] * 3;
      topTris[ti++] = mesh.topPositions[a];
      topTris[ti++] = mesh.topPositions[a + 1];
      topTris[ti++] = mesh.topPositions[a + 2];
      topTris[ti++] = mesh.topPositions[b];
      topTris[ti++] = mesh.topPositions[b + 1];
      topTris[ti++] = mesh.topPositions[b + 2];
      topTris[ti++] = mesh.topPositions[c];
      topTris[ti++] = mesh.topPositions[c + 1];
      topTris[ti++] = mesh.topPositions[c + 2];
    }
    return {
      mode,
      modeLabel: 'Cutaway',
      triangles: cut.cutawayWatertightTriangles,
      groups: [
        { name: 'cutaway_terrain_surface', triangles: topTris },
        { name: 'cutaway_outer_walls', triangles: cut.cutOuterWallPositions },
        { name: 'cutaway_inner_strata_walls', triangles: cut.cutInnerWallPositions },
        { name: 'cutaway_l_base', triangles: cut.cutBottomPositions },
      ],
      triangleCount: cut.cutawayTriangleCount,
      watertight: true,
    };
  }

  if (mode === 'exploded') {
    const half = mesh.worldSize * 0.5;
    const bedrockTris = buildClosedBoxTriangles(-half, half, 0, 0.4, -half, half);
    const mineralTris = buildClosedBoxTriangles(
      -half + 0.08,
      half - 0.08,
      0.86,
      1.18,
      -half + 0.08,
      half - 0.08
    );
    const aquiferTris = buildClosedBoxTriangles(
      -half + 0.06,
      half - 0.06,
      1.72,
      2.22,
      -half + 0.06,
      half - 0.06
    );

    // Lifted watertight terrain relief plate (top at y + lift, flat bottom at baseThickness + lift - 0.30)
    const liftY = 1.3;
    const plateBotY = mesh.baseThickness + liftY - 0.3;
    const res = mesh.resolution;
    const topTriCount = mesh.topIndices.length / 3;
    const wallTriCount = (res - 1) * 4 * 2;
    const botTriCount = (res - 1) * 4;
    const shellTris = new Float32Array((topTriCount + wallTriCount + botTriCount) * 9);
    let si = 0;

    // Lifted top
    for (let i = 0; i < mesh.topIndices.length; i += 3) {
      const a = mesh.topIndices[i] * 3;
      const b = mesh.topIndices[i + 1] * 3;
      const c = mesh.topIndices[i + 2] * 3;
      shellTris[si++] = mesh.topPositions[a];
      shellTris[si++] = mesh.topPositions[a + 1] + liftY;
      shellTris[si++] = mesh.topPositions[a + 2];
      shellTris[si++] = mesh.topPositions[b];
      shellTris[si++] = mesh.topPositions[b + 1] + liftY;
      shellTris[si++] = mesh.topPositions[b + 2];
      shellTris[si++] = mesh.topPositions[c];
      shellTris[si++] = mesh.topPositions[c + 1] + liftY;
      shellTris[si++] = mesh.topPositions[c + 2];
    }
    // Lifted perimeter rim walls (y: top+lift -> plateBotY)
    for (let i = 0; i < mesh.wallPositions.length; i += 3) {
      shellTris[si++] = mesh.wallPositions[i];
      shellTris[si++] = mesh.wallPositions[i + 1] === 0 ? plateBotY : mesh.wallPositions[i + 1] + liftY;
      shellTris[si++] = mesh.wallPositions[i + 2];
    }
    // Lifted underside cap at y = plateBotY
    for (let i = 0; i < mesh.bottomPositions.length; i += 3) {
      shellTris[si++] = mesh.bottomPositions[i];
      shellTris[si++] = plateBotY;
      shellTris[si++] = mesh.bottomPositions[i + 2];
    }

    const totalLen = bedrockTris.length + mineralTris.length + aquiferTris.length + shellTris.length;
    const combined = new Float32Array(totalLen);
    let off = 0;
    combined.set(bedrockTris, off); off += bedrockTris.length;
    combined.set(mineralTris, off); off += mineralTris.length;
    combined.set(aquiferTris, off); off += aquiferTris.length;
    combined.set(shellTris, off);

    return {
      mode,
      modeLabel: 'Exploded',
      triangles: combined,
      groups: [
        { name: 'exploded_bedrock_plate', triangles: bedrockTris },
        { name: 'exploded_mineral_plate', triangles: mineralTris },
        { name: 'exploded_aquifer_plate', triangles: aquiferTris },
        { name: 'exploded_terrain_surface_plate', triangles: shellTris },
      ],
      triangleCount: totalLen / 9,
      watertight: true,
    };
  }

  // Solid (and X-Ray falls back to full solid manifold)
  const topTris = new Float32Array(mesh.topIndices.length * 3);
  let ti = 0;
  for (let i = 0; i < mesh.topIndices.length; i += 3) {
    const a = mesh.topIndices[i] * 3;
    const b = mesh.topIndices[i + 1] * 3;
    const c = mesh.topIndices[i + 2] * 3;
    topTris[ti++] = mesh.topPositions[a];
    topTris[ti++] = mesh.topPositions[a + 1];
    topTris[ti++] = mesh.topPositions[a + 2];
    topTris[ti++] = mesh.topPositions[b];
    topTris[ti++] = mesh.topPositions[b + 1];
    topTris[ti++] = mesh.topPositions[b + 2];
    topTris[ti++] = mesh.topPositions[c];
    topTris[ti++] = mesh.topPositions[c + 1];
    topTris[ti++] = mesh.topPositions[c + 2];
  }
  return {
    mode: 'solid',
    modeLabel: mode === 'xray' ? 'Solid (X-Ray)' : 'Solid',
    triangles: mesh.watertightTriangles,
    groups: [
      { name: 'terrain_surface', triangles: topTris },
      { name: 'strata_walls', triangles: mesh.wallPositions },
      { name: 'plinth_base', triangles: mesh.bottomPositions },
    ],
    triangleCount: mesh.triangleCount,
    watertight: true,
  };
}
