export type SoilClassId =
  | 'konkan_lateritic'
  | 'north_konkan_coastal'
  | 'sahyadri_loam'
  | 'deep_black_vertisol'
  | 'medium_black_regur'
  | 'eastern_red_yellow';

export interface DistrictSoilFallback {
  id: SoilClassId;
  inferred_class: string;
  texture_label: string;
  typical_ph: number;
  clay_pct: number;
  sand_pct: number;
  silt_pct: number;
  notes: string;
}

const KONKAN_LATERITIC: DistrictSoilFallback = {
  id: 'konkan_lateritic',
  inferred_class: 'Lateritic Soil (Coastal Konkan)',
  texture_label: 'Reddish-brown Konkan lateritic loam',
  typical_ph: 5.6,
  clay_pct: 36,
  sand_pct: 42,
  silt_pct: 22,
  notes: 'Acidic, iron-rich, well-drained lateritic soils suited to horticulture and paddy.',
};

const NORTH_KONKAN_COASTAL: DistrictSoilFallback = {
  id: 'north_konkan_coastal',
  inferred_class: 'Coastal Alluvial & Coarse Shallow Reddish-Brown',
  texture_label: 'Medium coastal sandy-clay loam',
  typical_ph: 6.4,
  clay_pct: 32,
  sand_pct: 44,
  silt_pct: 24,
  notes: 'Weathered basalt foothill and coastal alluvial soils.',
};

const SAHYADRI_LOAM: DistrictSoilFallback = {
  id: 'sahyadri_loam',
  inferred_class: 'Reddish-Brown Hill / Medium Black Transition',
  texture_label: 'Clay / Black-brown Sahyadri loam',
  typical_ph: 6.5,
  clay_pct: 41,
  sand_pct: 32,
  silt_pct: 27,
  notes: 'Western Ghat slopes carry acidic-neutral loams grading to black soils eastward.',
};

const DEEP_BLACK_VERTISOL: DistrictSoilFallback = {
  id: 'deep_black_vertisol',
  inferred_class: 'Deep Black Cotton Soil (Regur / Vertisol)',
  texture_label: 'Heavy montmorillonitic clay',
  typical_ph: 7.7,
  clay_pct: 52,
  sand_pct: 20,
  silt_pct: 28,
  notes: 'High moisture retention swell-shrink black soils derived from Deccan Trap basalt.',
};

const MEDIUM_BLACK_REGUR: DistrictSoilFallback = {
  id: 'medium_black_regur',
  inferred_class: 'Medium Black Soil (Regur / Inceptisol-Vertisol)',
  texture_label: 'Clay loam to silty clay',
  typical_ph: 7.5,
  clay_pct: 44,
  sand_pct: 26,
  silt_pct: 30,
  notes: 'Classic Deccan plateau black soils supporting cotton, soybean, jowar, and pulses.',
};

const EASTERN_RED_YELLOW: DistrictSoilFallback = {
  id: 'eastern_red_yellow',
  inferred_class: 'Yellowish-Brown & Red Mixed Alluvial / Vertisol',
  texture_label: 'Sandy clay loam to deep valley clay',
  typical_ph: 6.6,
  clay_pct: 34,
  sand_pct: 40,
  silt_pct: 26,
  notes: 'Derived from Archaean crystallines and Gondwana sediments; well suited to paddy.',
};

export const MH_SOIL_BY_DISTRICT: Record<string, DistrictSoilFallback> = {
  mumbai_city: NORTH_KONKAN_COASTAL,
  mumbai_suburban: NORTH_KONKAN_COASTAL,
  thane: NORTH_KONKAN_COASTAL,
  palghar: NORTH_KONKAN_COASTAL,
  raigad: KONKAN_LATERITIC,
  ratnagiri: KONKAN_LATERITIC,
  sindhudurg: KONKAN_LATERITIC,
  pune: SAHYADRI_LOAM,
  satara: SAHYADRI_LOAM,
  kolhapur: SAHYADRI_LOAM,
  sangli: MEDIUM_BLACK_REGUR,
  solapur: MEDIUM_BLACK_REGUR,
  nashik: MEDIUM_BLACK_REGUR,
  dhule: MEDIUM_BLACK_REGUR,
  nandurbar: MEDIUM_BLACK_REGUR,
  jalgaon: DEEP_BLACK_VERTISOL,
  ahilyanagar: MEDIUM_BLACK_REGUR,
  chhatrapati_sambhajinagar: MEDIUM_BLACK_REGUR,
  jalna: MEDIUM_BLACK_REGUR,
  beed: MEDIUM_BLACK_REGUR,
  latur: DEEP_BLACK_VERTISOL,
  dharashiv: MEDIUM_BLACK_REGUR,
  nanded: DEEP_BLACK_VERTISOL,
  parbhani: DEEP_BLACK_VERTISOL,
  hingoli: DEEP_BLACK_VERTISOL,
  amravati: DEEP_BLACK_VERTISOL,
  akola: DEEP_BLACK_VERTISOL,
  buldhana: MEDIUM_BLACK_REGUR,
  washim: MEDIUM_BLACK_REGUR,
  yavatmal: DEEP_BLACK_VERTISOL,
  nagpur: DEEP_BLACK_VERTISOL,
  wardha: DEEP_BLACK_VERTISOL,
  chandrapur: DEEP_BLACK_VERTISOL,
  bhandara: EASTERN_RED_YELLOW,
  gondia: EASTERN_RED_YELLOW,
  gadchiroli: EASTERN_RED_YELLOW,
};
