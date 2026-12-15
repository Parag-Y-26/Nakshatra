/**
 * Shared European Air Quality Index (EAQI) calculator following the
 * European Environment Agency (EEA) 2024 revised hourly pollutant breakpoints
 * (matching Open-Meteo Air Quality / CAMS European AQI).
 *
 * Band scale:
 *   0–20   Good
 *   20–40  Fair
 *   40–60  Moderate
 *   60–80  Poor
 *   80–100 Very poor
 *   >100   Extremely poor
 *
 * Hourly concentration breakpoints (µg/m³) [Good, Fair, Moderate, Poor, Very poor]:
 *   PM2.5 : [0, 5, 15, 50, 90, 140]
 *   PM10  : [0, 15, 45, 120, 195, 270]
 *   NO2   : [0, 10, 25, 60, 100, 150]
 *   O3    : [0, 60, 100, 120, 160, 180]
 *   SO2   : [0, 20, 40, 125, 190, 275]
 *
 * Overall EAQI is the maximum (worst-case) pollutant sub-index, linearly
 * interpolated within each concentration band (and extrapolated linearly above
 * 100 using the top band's slope).
 */

export type EaqiPollutant = 'pm2_5' | 'pm10' | 'no2' | 'o3' | 'so2';

export interface EaqiPollutantsInput {
  pm2_5?: number | null;
  pm10?: number | null;
  no2?: number | null;
  o3?: number | null;
  so2?: number | null;
}

export interface EaqiBreakdown {
  eaqi: number | null;
  status_label: string;
  dominant_pollutant: EaqiPollutant | null;
  sub_indices: Partial<Record<EaqiPollutant, number>>;
}

export const EEA_2024_BREAKPOINTS: Readonly<
  Record<EaqiPollutant, readonly [number, number, number, number, number, number]>
> = {
  pm2_5: [0, 5, 15, 50, 90, 140],
  pm10: [0, 15, 45, 120, 195, 270],
  no2: [0, 10, 25, 60, 100, 150],
  o3: [0, 60, 100, 120, 160, 180],
  so2: [0, 20, 40, 125, 190, 275],
};

const POLLUTANT_ORDER: readonly EaqiPollutant[] = ['pm2_5', 'pm10', 'no2', 'o3', 'so2'];

/** Classify an EEA European AQI numeric score into its official qualitative band label. */
export function classifyEaqiLabel(eaqi: number | null): string {
  if (eaqi === null || !Number.isFinite(eaqi)) return 'Unknown';
  if (eaqi <= 20) return 'Good';
  if (eaqi <= 40) return 'Fair';
  if (eaqi <= 60) return 'Moderate';
  if (eaqi <= 80) return 'Poor';
  if (eaqi <= 100) return 'Very poor';
  return 'Extremely poor';
}

/**
 * Compute the unrounded EEA 2024 sub-index for a single pollutant concentration (µg/m³)
 * using piecewise linear interpolation across the 5 finite bands [0..100] and linear
 * continuation above the "Very poor" upper threshold.
 */
export function computePollutantSubIndex(
  pollutant: EaqiPollutant,
  concentrationUgM3: number
): number {
  if (!Number.isFinite(concentrationUgM3) || concentrationUgM3 <= 0) {
    return 0;
  }
  const breaks = EEA_2024_BREAKPOINTS[pollutant];
  for (let i = 0; i < 5; i++) {
    const low = breaks[i];
    const high = breaks[i + 1];
    if (concentrationUgM3 <= high) {
      const idxLow = i * 20;
      return idxLow + ((concentrationUgM3 - low) / (high - low)) * 20;
    }
  }
  // Above the "Very poor" upper threshold (>100, Extremely poor): extrapolate using top band slope
  const topWidth = breaks[5] - breaks[4];
  return 100 + ((concentrationUgM3 - breaks[5]) / topWidth) * 20;
}

/**
 * Compute the consolidated EEA 2024 European Air Quality Index breakdown across
 * any subset of { pm2_5, pm10, no2, o3, so2 } in µg/m³.
 */
export function computeEaqiBreakdown(pollutants: EaqiPollutantsInput): EaqiBreakdown {
  const subIndices: Partial<Record<EaqiPollutant, number>> = {};
  let maxVal = -Infinity;
  let dominant: EaqiPollutant | null = null;

  for (const key of POLLUTANT_ORDER) {
    const raw = pollutants[key];
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) continue;
    const sub = computePollutantSubIndex(key, raw);
    subIndices[key] = Math.round(sub * 10) / 10;
    if (sub > maxVal) {
      maxVal = sub;
      dominant = key;
    }
  }

  if (dominant === null || !Number.isFinite(maxVal)) {
    return {
      eaqi: null,
      status_label: 'Unknown',
      dominant_pollutant: null,
      sub_indices: {},
    };
  }

  const eaqi = Math.round(maxVal);
  return {
    eaqi,
    status_label: classifyEaqiLabel(eaqi),
    dominant_pollutant: dominant,
    sub_indices: subIndices,
  };
}

/**
 * Compute the consolidated EEA 2024 European Air Quality Index (rounded integer,
 * or null if no valid pollutant concentrations were supplied).
 */
export function computeEaqi(pollutants: EaqiPollutantsInput): number | null {
  return computeEaqiBreakdown(pollutants).eaqi;
}
