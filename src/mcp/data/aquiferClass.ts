/**
 * Shared aquifer classification and hydrogeological index table used by BOTH
 * the 2D spatial field renderer (`src/mcp/spatialFields.ts`) and the 3D subsurface
 * composition engine (`src/mcp/subsurface3d.ts`).
 *
 * Explicit class-based rules prevent substring-order bugs (such as Purna saline alluvium,
 * coastal salinity-intrusion alluvium, or scarcity-zone Tapi fringes scoring as fresh
 * high-yield inland alluvium).
 */

export type AquiferArchetype =
  | 'alluvial'
  | 'fractured_basalt'
  | 'laterite'
  | 'gondwana_sedimentary'
  | 'crystalline';

export interface AquiferClassification {
  archetype: AquiferArchetype;
  isSalineBelt: boolean;
  isCoastalAlluvium: boolean;
  isScarcity: boolean;
  /** Normalized 0..1 regional aquifer recharge/yield index for district-scale 2D choropleth. */
  score: number;
}

/** Explicit regional score table by hydrogeological class and constraint flag. */
export const AQUIFER_CLASS_SCORES = {
  fresh_inland_alluvial: 0.86,
  laterite_inland: 0.74,
  laterite_coastal: 0.66,
  gondwana_sedimentary: 0.72,
  coastal_alluvium_salinity_risk: 0.48,
  purna_saline_alluvium: 0.46,
  fractured_basalt_vesicular: 0.48,
  fractured_basalt_standard: 0.44,
  crystalline_basement: 0.36,
  scarcity_alluvial_cap: 0.36,
  scarcity_basalt_standard: 0.28,
  scarcity_basalt_low_yield: 0.24,
} as const;

export function classifyDistrictAquifer(
  aquiferName: string,
  agroZone = ''
): AquiferClassification {
  const a = aquiferName.toLowerCase();
  const z = agroZone.toLowerCase();

  const isSalineBelt = a.includes('saline') || a.includes('purna');
  const isScarcity = z.includes('scarcity') || a.includes('low-yield');
  const isCoastalZone = a.includes('coastal') || z.includes('coastal');
  const isCoastalAlluvium =
    a.includes('coastal') &&
    (a.includes('alluv') || a.includes('sediment') || a.includes('sand'));

  // Determine hydrogeological archetype using dominant formation precedence
  const purnaOrTapiIdx = a.search(/purna|tapi/);
  const alluvIdx = a.search(/alluv|coastal sediment|coastal sand/);
  const gondwanaIdx = a.search(/gondwana|sandstone|limestone|vindhyan/);
  const crystallineIdx = a.search(/crystalline|gneiss|schist|metamorphic|sakoli/);
  const lateriteIdx = a.search(/laterit/);

  let archetype: AquiferArchetype;
  if (isSalineBelt || purnaOrTapiIdx !== -1) {
    archetype = 'alluvial';
  } else if (lateriteIdx !== -1 && (alluvIdx === -1 || lateriteIdx < alluvIdx)) {
    archetype = 'laterite';
  } else if (
    gondwanaIdx !== -1 &&
    (crystallineIdx === -1 || gondwanaIdx < crystallineIdx)
  ) {
    archetype = 'gondwana_sedimentary';
  } else if (
    crystallineIdx !== -1 &&
    (alluvIdx === -1 || crystallineIdx < alluvIdx)
  ) {
    archetype = 'crystalline';
  } else if (alluvIdx !== -1) {
    archetype = 'alluvial';
  } else {
    archetype = 'fractured_basalt';
  }

  // Score assignment: explicit penalty/cap checks BEFORE fresh alluvium
  let score: number;
  if (isSalineBelt) {
    score = AQUIFER_CLASS_SCORES.purna_saline_alluvium;
  } else if (isScarcity) {
    if (archetype === 'alluvial') {
      score = AQUIFER_CLASS_SCORES.scarcity_alluvial_cap;
    } else if (a.includes('low-yield')) {
      score = AQUIFER_CLASS_SCORES.scarcity_basalt_low_yield;
    } else {
      score = AQUIFER_CLASS_SCORES.scarcity_basalt_standard;
    }
  } else if (isCoastalAlluvium) {
    score =
      archetype === 'laterite'
        ? AQUIFER_CLASS_SCORES.laterite_coastal - 0.06
        : AQUIFER_CLASS_SCORES.coastal_alluvium_salinity_risk;
  } else if (archetype === 'alluvial') {
    score = AQUIFER_CLASS_SCORES.fresh_inland_alluvial;
  } else if (archetype === 'laterite') {
    score = isCoastalZone
      ? AQUIFER_CLASS_SCORES.laterite_coastal
      : AQUIFER_CLASS_SCORES.laterite_inland;
  } else if (archetype === 'gondwana_sedimentary') {
    score = AQUIFER_CLASS_SCORES.gondwana_sedimentary;
  } else if (archetype === 'crystalline') {
    score = AQUIFER_CLASS_SCORES.crystalline_basement;
  } else {
    score =
      a.includes('vesicular') || a.includes('multi-flow')
        ? AQUIFER_CLASS_SCORES.fractured_basalt_vesicular
        : AQUIFER_CLASS_SCORES.fractured_basalt_standard;
  }

  return {
    archetype,
    isSalineBelt,
    isCoastalAlluvium,
    isScarcity,
    score,
  };
}
