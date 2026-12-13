import type { AreaProfile } from '../types/geo';
import { clamp01, fbm2D } from './spatialFields';
import type { SolidTerrainMeshData, TerrainGridData } from './terrain3d';

export type CompositionMode = 'cutaway' | 'solid' | 'xray' | 'exploded';

export type AquiferArchetype =
  | 'alluvial'
  | 'fractured_basalt'
  | 'laterite'
  | 'gondwana_sedimentary'
  | 'crystalline';

export type MineralGeometryKind = 'seam' | 'lens' | 'vein' | 'lode' | 'geode' | 'columnar';

export interface MineralFormationSpec {
  id: string;
  name: string;
  shortLabel: string;
  category: 'major' | 'minor' | 'host';
  geometryKind: MineralGeometryKind;
  /** Normalized depth below surface inside the subsurface plinth (0 = top of plinth, 1 = bottom y=0). */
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
  /** Top fraction from surface (0 = ground surface, 1 = bottom of plinth). */
  topFrac: number;
  /** Bottom fraction from surface. */
  bottomFrac: number;
  colorHex: string;
  pattern: 'soil' | 'laterite' | 'alluvium' | 'fractured' | 'sedimentary' | 'crystalline' | 'basalt';
}

export interface SubsurfaceComposition {
  district: string;
  soilLabel: string;
  soilColorHex: string;
  hasGroundwater: boolean;
  groundwater: {
    depthMbgl: number;
    isMeasured: boolean;
    /** Saturation 0..1 driven by rainfall & aquifer recharge. */
    saturation: number;
    /** Normalized vertical position inside plinth (0 = bottom y=0, 1 = plinth top / lowest surface). */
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
  /** Outer skirt walls excluding the open SE cutaway faces. */
  cutOuterWallPositions: Float32Array;
  cutOuterWallNormals: Float32Array;
  cutOuterWallUvs: Float32Array;
  /** Two interior cross-section walls facing +X and +Z right toward the isometric camera. */
  cutInnerWallPositions: Float32Array;
  cutInnerWallNormals: Float32Array;
  cutInnerWallUvs: Float32Array;
  /** Corner coordinates where cutaway notch begins (in world units). */
  cutWorldX: number;
  cutWorldZ: number;
  cutRowIndex: number;
  cutColIndex: number;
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

function classifyAquiferArchetype(aquiferName: string): AquiferArchetype {
  const a = aquiferName.toLowerCase();
  if (a.includes('alluv') || a.includes('purna') || a.includes('tapi')) return 'alluvial';
  if (a.includes('gondwana') || a.includes('sandstone') || a.includes('limestone') || a.includes('vindhyan')) {
    return 'gondwana_sedimentary';
  }
  if (a.includes('laterit')) return 'laterite';
  if (a.includes('crystalline') || a.includes('gneiss') || a.includes('schist') || a.includes('metamorphic')) {
    return 'crystalline';
  }
  return 'fractured_basalt';
}

function parseMineralFormations(
  mineralsList: string[],
  majorDeposits: string[],
  belt: string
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
        depthFrac: 0.30,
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
        thicknessFrac: 0.10,
        colorHex: '#3f5a36',
        accentHex: '#84cc16',
        roughness: 0.30,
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

  const joined = mineralsList.join(' | ').toLowerCase();
  if (formations.length === 0) {
    // Honest Deccan Trap / local rock host representation (never fabricate metallic ores!)
    const hasLaterite = joined.includes('laterite');
    if (hasLaterite) {
      pushUnique({
        id: 'laterite_cap',
        name: 'Plateau Laterite Capping',
        shortLabel: 'Laterite Cap',
        category: 'minor',
        geometryKind: 'lens',
        depthFrac: 0.26,
        thicknessFrac: 0.10,
        colorHex: '#a34a2e',
        accentHex: '#d97757',
        roughness: 0.78,
        metalness: 0.08,
        depositHint: primaryDeposit,
      });
    }
    pushUnique({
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
      depositHint: 'Deccan basalt host rock (minor construction aggregate; no major metallic belt)',
    });
  }

  const topFormations = formations.slice(0, 3);
  const hasMajorMinerals =
    !noMajorFlag && topFormations.some((f) => f.category === 'major');

  return { formations: topFormations, hasMajorMinerals };
}

/**
 * Derives a scientifically grounded 3D geological & hydrogeological subsurface composition
 * from the active AreaProfile (groundwater/aquifer, minerals, soil, rainfall) and DEM grid.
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
  const archetype = classifyAquiferArchetype(aquiferName);
  const isSalineBelt = aquiferName.toLowerCase().includes('saline') || aquiferName.toLowerCase().includes('purna');

  const annualRainMm = rain?.annual_mm ?? 950;
  const isMeasured = gw?.water_level_mbgl !== null && gw?.water_level_mbgl !== undefined;

  // Indicative depth to water table (m below ground level) when GSDA live well telemetry is unavailable
  let depthMbgl: number;
  if (isMeasured && gw?.water_level_mbgl !== null && gw?.water_level_mbgl !== undefined) {
    depthMbgl = Math.max(1.5, Math.min(45, gw.water_level_mbgl));
  } else {
    const rainFactor = clamp01((annualRainMm - 450) / 2400);
    const archetypeBase =
      archetype === 'laterite'
        ? 5.5
        : archetype === 'alluvial'
          ? 8.5
          : archetype === 'gondwana_sedimentary'
            ? 10.5
            : archetype === 'crystalline'
              ? 11.5
              : 12.5;
    depthMbgl = Math.round((archetypeBase + (1 - rainFactor) * 11.5) * 10) / 10;
  }

  const saturation = clamp01(
    (archetype === 'alluvial' ? 0.78 : archetype === 'laterite' ? 0.80 : archetype === 'gondwana_sedimentary' ? 0.74 : 0.60) *
      0.55 +
      clamp01((annualRainMm - 400) / 2200) * 0.45
  );

  // Plinth normalized height (0 = bottom y=0, 1 = plinth top just below lowest terrain valley)
  // Shallower water table (smaller depthMbgl) -> sits higher in plinth (~0.76)
  // Deeper water table (24+ m bgl) -> sits lower in plinth (~0.46)
  const waterTablePlinthFrac = clamp01(0.80 - ((depthMbgl - 3) / 26) * 0.34);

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
    mineralBelt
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
      label: archetype === 'alluvial' ? 'Vadose Alluvium' : archetype === 'laterite' ? 'Lateritic Crust' : 'Weathered Regolith',
      sublabel: 'Unsaturated percolation zone',
      topFrac: Math.min(0.16, wtFromTop * 0.55),
      bottomFrac: wtFromTop,
      colorHex: archetype === 'laterite' ? '#8c4c34' : archetype === 'alluvial' ? '#8e7c61' : '#655c54',
      pattern: archetype === 'alluvial' ? 'alluvium' : archetype === 'laterite' ? 'laterite' : 'fractured',
    },
    {
      id: 'aquifer',
      label: 'Aquifer & Water Table',
      sublabel: aquiferName,
      topFrac: wtFromTop,
      bottomFrac: aqBotFromTop,
      colorHex: aquiferColorHex,
      pattern: archetype === 'alluvial' ? 'alluvium' : archetype === 'gondwana_sedimentary' ? 'sedimentary' : 'fractured',
    },
    {
      id: 'mineral_host',
      label: hasMajorMinerals ? `Mineral Horizon (${formations[0]?.shortLabel ?? 'Ore'})` : 'Basalt Flow Zone',
      sublabel: mineralBelt,
      topFrac: aqBotFromTop,
      bottomFrac: Math.min(0.84, Math.max(aqBotFromTop + 0.18, 0.78)),
      colorHex: hasMajorMinerals ? '#4c4643' : '#43454c',
      pattern: archetype === 'gondwana_sedimentary' ? 'sedimentary' : isCrystallineBasement ? 'crystalline' : 'basalt',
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
    hasGroundwater: hasAquifer,
    groundwater: {
      depthMbgl,
      isMeasured,
      saturation: Math.round(saturation * 100) / 100,
      waterTablePlinthFrac,
      isSalineBelt,
      waterColorHex,
      label: isMeasured ? `${depthMbgl.toFixed(1)} m bgl (measured)` : `~${depthMbgl.toFixed(1)} m bgl (modeled)`,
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
 * Evaluates the undulating 3D water-table Y coordinate at world (x, z),
 * strictly guaranteed to sit below the local surface and above the plinth floor.
 */
export function evaluateWaterTableY(
  x: number,
  z: number,
  mesh: SolidTerrainMeshData,
  composition: SubsurfaceComposition
): number {
  const half = mesh.worldSize * 0.5;
  const u = clamp01((x + half) / mesh.worldSize);
  const v = clamp01((z + half) / mesh.worldSize);

  const surfaceY = mesh.groundHeightAt(x, z);
  const plinthWaterBase = mesh.baseThickness * composition.groundwater.waterTablePlinthFrac;

  // Water table gently mirrors topography (hydraulic head rises modestly under hills, hugs valleys)
  const localReliefAboveMin = Math.max(0, surfaceY - mesh.baseThickness);
  const topoFollow = localReliefAboveMin * 0.22;
  const gentleWave = (fbm2D(u * 4.5 + 1.3, v * 4.5 - 2.1) - 0.5) * 0.08;

  const rawY = plinthWaterBase + topoFollow + gentleWave;
  const minAllowed = Math.max(0.28, mesh.baseThickness * 0.25);
  const maxAllowed = surfaceY - 0.14;
  return Math.max(minAllowed, Math.min(maxAllowed, rawY));
}

/**
 * Builds the 3/4 Corner-Cutaway Terrain Block geometry:
 * Removes the front-SE quadrant (+X > cutWorldX && +Z > cutWorldZ) facing the default isometric camera
 * and caps the two exposed interior cross-section walls with exact geological strata UVs.
 */
export function buildCutawayTerrainGeometry(
  mesh: SolidTerrainMeshData,
  cutFraction = 0.54
): CutawaySubsurfaceGeometryData {
  const res = mesh.resolution;
  const half = mesh.worldSize * 0.5;
  const cutCol = Math.max(4, Math.min(res - 5, Math.round((res - 1) * cutFraction)));
  const cutRow = Math.max(4, Math.min(res - 5, Math.round((res - 1) * cutFraction)));

  const cutWorldX = -half + (cutCol / (res - 1)) * mesh.worldSize;
  const cutWorldZ = -half + (cutRow / (res - 1)) * mesh.worldSize;

  // 1. Top surface triangles excluding cells strictly inside the SE cutaway quadrant (r >= cutRow && c >= cutCol)
  const indices: number[] = [];
  for (let r = 0; r < res - 1; r++) {
    for (let c = 0; c < res - 1; c++) {
      if (r >= cutRow && c >= cutCol) continue;
      const v00 = r * res + c;
      const v10 = (r + 1) * res + c;
      const v11 = (r + 1) * res + (c + 1);
      const v01 = r * res + (c + 1);
      indices.push(v00, v10, v11, v00, v11, v01);
    }
  }

  const getTopVertex = (r: number, c: number): [number, number, number] => {
    const i = (r * res + c) * 3;
    return [mesh.topPositions[i], mesh.topPositions[i + 1], mesh.topPositions[i + 2]];
  };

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
    // Wall UV.y = 0 at ground surface (ay/by), 1 at bottom y=0 (matching CanvasTexture top=0, bottom=1 with flipY=true?
    // Remember THREE.CanvasTexture has flipY=true: uv.y = 1 maps to top of canvas (surface soil), uv.y = 0 maps to bottom of canvas (deep bedrock)!
    // Using ay / maxTopY on top and 0 at base keeps horizontal bands level across ridges and valleys,
    // while scaling subsurface bands directly against baseThickness gives consistent groundwater/mineral alignment!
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

  // 2. Outer walls (South only 0..cutCol, East only 0..cutRow, full North, full West)
  const outerPos: number[] = [];
  const outerNorm: number[] = [];
  const outerUv: number[] = [];

  // Partial South wall (z = +half, c: 0..cutCol-1, normal +Z)
  for (let c = 0; c < cutCol; c++) {
    const [ax, ay, az] = getTopVertex(res - 1, c);
    const [bx, by, bz] = getTopVertex(res - 1, c + 1);
    pushWallQuad(outerPos, outerNorm, outerUv, ax, ay, az, bx, by, bz, 0, 0, 1, c / (res - 1), (c + 1) / (res - 1));
  }

  // Partial East wall (x = +half, r: cutRow down to 1, normal +X)
  for (let r = cutRow; r > 0; r--) {
    const [ax, ay, az] = getTopVertex(r, res - 1);
    const [bx, by, bz] = getTopVertex(r - 1, res - 1);
    pushWallQuad(
      outerPos,
      outerNorm,
      outerUv,
      ax,
      ay,
      az,
      bx,
      by,
      bz,
      1,
      0,
      0,
      (res - 1 - r) / (res - 1),
      (res - r) / (res - 1)
    );
  }

  // Full North wall (z = -half, normal -Z)
  for (let c = res - 1; c > 0; c--) {
    const [ax, ay, az] = getTopVertex(0, c);
    const [bx, by, bz] = getTopVertex(0, c - 1);
    pushWallQuad(
      outerPos,
      outerNorm,
      outerUv,
      ax,
      ay,
      az,
      bx,
      by,
      bz,
      0,
      0,
      -1,
      (res - 1 - c) / (res - 1),
      (res - c) / (res - 1)
    );
  }

  // Full West wall (x = -half, normal -X)
  for (let r = 0; r < res - 1; r++) {
    const [ax, ay, az] = getTopVertex(r, 0);
    const [bx, by, bz] = getTopVertex(r + 1, 0);
    pushWallQuad(outerPos, outerNorm, outerUv, ax, ay, az, bx, by, bz, -1, 0, 0, r / (res - 1), (r + 1) / (res - 1));
  }

  // 3. Two Interior Geological Cross-Section Walls facing the camera (+Z and +X)
  const innerPos: number[] = [];
  const innerNorm: number[] = [];
  const innerUv: number[] = [];

  // Interior Z-cut wall (z = cutWorldZ, c: cutCol..res-2, facing +Z outward into the open cavity)
  for (let c = cutCol; c < res - 1; c++) {
    const [ax, ay, az] = getTopVertex(cutRow, c);
    const [bx, by, bz] = getTopVertex(cutRow, c + 1);
    pushWallQuad(
      innerPos,
      innerNorm,
      innerUv,
      ax,
      ay,
      az,
      bx,
      by,
      bz,
      0,
      0,
      1,
      c / (res - 1),
      (c + 1) / (res - 1)
    );
  }

  // Interior X-cut wall (x = cutWorldX, r: res-1 down to cutRow+1, facing +X outward into the open cavity)
  for (let r = res - 1; r > cutRow; r--) {
    const [ax, ay, az] = getTopVertex(r, cutCol);
    const [bx, by, bz] = getTopVertex(r - 1, cutCol);
    pushWallQuad(
      innerPos,
      innerNorm,
      innerUv,
      ax,
      ay,
      az,
      bx,
      by,
      bz,
      1,
      0,
      0,
      (res - 1 - r) / (res - 1),
      (res - r) / (res - 1)
    );
  }

  return {
    cutTopPositions: mesh.topPositions,
    cutTopUvs: mesh.topUvs,
    cutTopIndices: new Uint32Array(indices),
    cutOuterWallPositions: new Float32Array(outerPos),
    cutOuterWallNormals: new Float32Array(outerNorm),
    cutOuterWallUvs: new Float32Array(outerUv),
    cutInnerWallPositions: new Float32Array(innerPos),
    cutInnerWallNormals: new Float32Array(innerNorm),
    cutInnerWallUvs: new Float32Array(innerUv),
    cutWorldX,
    cutWorldZ,
    cutRowIndex: cutRow,
    cutColIndex: cutCol,
  };
}
