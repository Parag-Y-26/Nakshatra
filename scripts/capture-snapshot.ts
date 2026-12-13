/**
 * Capture real AreaProfile snapshots by calling buildAreaProfile() directly.
 * Output is saved to src/mcp/data/exampleSnapshots.json with provenance.kind='snapshot'
 * and confidence capped at 'medium' so static examples can never drift from code.
 *
 * Usage: npx tsx scripts/capture-snapshot.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import type { AreaProfile, ConfidenceLevel, LayerResult } from '../src/types/geo';
import { buildAreaProfile } from '../src/mcp/layers';

const CAPTURE_TARGETS: Array<{
  key: 'waksai' | 'chandrapur' | 'ratnagiri';
  coords: string;
  short_name: string;
  display_name: string;
}> = [
  {
    key: 'waksai',
    // Verified against Nominatim OSM node 9083672800 (Waksai village, Mawal, Pune)
    coords: '18.76363,73.45275',
    short_name: 'Waksai, Pune District',
    display_name: 'Waksai, Mawal Subdistrict, Pune District, Maharashtra',
  },
  {
    key: 'chandrapur',
    // Chandrapur city headquarters
    coords: '19.9615,79.2961',
    short_name: 'Chandrapur, Chandrapur District',
    display_name: 'Chandrapur, Chandrapur District, Nagpur Division, Maharashtra',
  },
  {
    key: 'ratnagiri',
    // Ratnagiri town headquarters
    coords: '16.9902,73.3120',
    short_name: 'Ratnagiri, Ratnagiri District',
    display_name: 'Ratnagiri, Ratnagiri District, Konkan Division, Maharashtra',
  },
];

function capConfidence(c: ConfidenceLevel): ConfidenceLevel {
  return c === 'high' ? 'medium' : c;
}

function markLayerSnapshot<T>(layer: LayerResult<T>, capturedAt: string): LayerResult<T> {
  return {
    ...layer,
    provenance: {
      ...layer.provenance,
      kind: 'snapshot',
      retrieved_at: capturedAt,
      confidence: capConfidence(layer.provenance.confidence),
    },
  };
}

async function main() {
  const capturedAt = new Date().toISOString();
  const capturedDate = capturedAt.slice(0, 10);
  const snapshots: Record<string, AreaProfile> = {};

  for (const target of CAPTURE_TARGETS) {
    console.log(`Capturing live snapshot for ${target.key} (${target.coords})...`);
    const profile = await buildAreaProfile(target.coords, 2, false);

    snapshots[target.key] = {
      ...profile,
      is_snapshot: true,
      snapshot_captured_at: capturedDate,
      generated_at: capturedAt,
      place: {
        ...profile.place,
        short_name: target.short_name,
        display_name: target.display_name,
        confidence: capConfidence(profile.place.confidence),
        source: `Static example snapshot captured ${capturedDate} via buildAreaProfile`,
      },
      terrain: markLayerSnapshot(profile.terrain, capturedAt),
      layers: {
        aqi: markLayerSnapshot(profile.layers.aqi, capturedAt),
        wind: markLayerSnapshot(profile.layers.wind, capturedAt),
        rainfall: markLayerSnapshot(profile.layers.rainfall, capturedAt),
        groundwater: markLayerSnapshot(profile.layers.groundwater, capturedAt),
        minerals: markLayerSnapshot(profile.layers.minerals, capturedAt),
        infra: markLayerSnapshot(profile.layers.infra, capturedAt),
        forest: markLayerSnapshot(profile.layers.forest, capturedAt),
        soil: markLayerSnapshot(profile.layers.soil, capturedAt),
        surface_water: markLayerSnapshot(profile.layers.surface_water, capturedAt),
        crops: markLayerSnapshot(profile.layers.crops, capturedAt),
      },
    };
  }

  const outPath = path.resolve(process.cwd(), 'src/mcp/data/exampleSnapshots.json');
  fs.writeFileSync(outPath, `${JSON.stringify(snapshots, null, 2)}\n`, 'utf8');
  console.log(`Wrote real captured snapshots to ${outPath} (captured_at=${capturedAt})`);
}

main().catch((err) => {
  console.error('Snapshot capture failed:', err);
  process.exit(1);
});
