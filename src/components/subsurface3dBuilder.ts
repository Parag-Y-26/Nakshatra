import * as THREE from 'three';
import {
  buildCutawayTerrainGeometry,
  computePiezometerPosition,
  computeSafeCutFraction,
  evaluateWaterTableY,
  innerWallCoordAtU,
  mineralWorldY,
  outerWallCoordAtU,
  type CompositionMode,
  type MineralFormationSpec,
  type SubsurfaceComposition,
} from '../mcp/subsurface3d';
import { clamp01 } from '../mcp/spatialFields';
import type { SolidTerrainMeshData } from '../mcp/terrain3d';

export interface SubsurfaceLayerVisibility {
  groundwater: boolean;
  aquifer: boolean;
  minerals: boolean;
}

/** Deterministic pseudo-random helper [0..1) so procedural 3D ore clusters stay rock-solid across re-renders. */
function seeded01(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

/** Safely disposes all BufferGeometries, Materials, and CanvasTextures under an Object3D subtree. */
export function disposeObject3D(root: THREE.Object3D): void {
  const disposedGeos = new Set<THREE.BufferGeometry>();
  const disposedMats = new Set<THREE.Material>();
  const disposedTex = new Set<THREE.Texture>();

  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.LineSegments) {
      if (obj.geometry && !disposedGeos.has(obj.geometry)) {
        disposedGeos.add(obj.geometry);
        obj.geometry.dispose();
      }
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m || disposedMats.has(m)) continue;
        disposedMats.add(m);
        if ('map' in m && m.map instanceof THREE.Texture && !disposedTex.has(m.map)) {
          disposedTex.add(m.map);
          m.map.dispose();
        }
        m.dispose();
      }
    }
  });
}

/**
 * Generates a data-driven 1024×512 procedural geological cross-section CanvasTexture
 * aligned to the exact world-Y height of the terrain plinth and hills:
 *   - uv.y = 1 (top of canvas, py = 0)  -> maxTopY (highest mountain peak)
 *   - uv.y = baseThickness / maxTopY    -> datum break (true-scale terrain above / schematic subsurface below)
 *   - uv.y = 0 (bottom of canvas, py=h) -> y = 0 (deep bedrock base)
 *
 * Per-column water table height is evaluated via `evaluateWaterTableY(wx, wz, mesh, composition)`
 * using `wallCoordAtU(u)` so wall waterlines match the 3D water table surface with zero gap or sine drift.
 * Mineral stripes are painted at `mineralWorldY(spec, mesh.baseThickness)` matching the 3D mineral meshes.
 */
export function buildDynamicStrataTexture(
  mesh: SolidTerrainMeshData,
  composition: SubsurfaceComposition,
  visibility: SubsurfaceLayerVisibility,
  maxAnisotropy: number,
  wallCoordAtU: (u: number) => { x: number; z: number } = (u) =>
    outerWallCoordAtU(u, mesh.worldSize)
): THREE.CanvasTexture {
  const w = 1024;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const maxTopY = Math.max(0.01, mesh.baseThickness + mesh.targetReliefY);
  const worldYToPx = (worldY: number) => Math.round((1 - clamp01(worldY / maxTopY)) * h);

  const plinthTopPx = worldYToPx(mesh.baseThickness);
  const aqBotWorldY = Math.max(0.22, mesh.baseThickness * composition.aquifer.bottomPlinthFrac);
  const aqBotPx = worldYToPx(aqBotWorldY);

  // Sample exact per-column water table pixel Y along the wall using evaluateWaterTableY (zero sine wave)
  const sampleStepPx = 8;
  const colSamples = Math.floor(w / sampleStepPx) + 1;
  const wtPxBySample = new Float32Array(colSamples);
  let meanWtPx = 0;
  for (let i = 0; i < colSamples; i++) {
    const px = Math.min(w, i * sampleStepPx);
    const u = px / w;
    const { x: wx, z: wz } = wallCoordAtU(u);
    const wtY = evaluateWaterTableY(wx, wz, mesh, composition);
    const py = worldYToPx(wtY);
    wtPxBySample[i] = py;
    meanWtPx += py;
  }
  meanWtPx /= colSamples;

  // 1. Base Rock & Soil Vertical Stratigraphy
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0.0, composition.soilColorHex);
  grad.addColorStop(clamp01((plinthTopPx + 14) / h), composition.soilColorHex);
  grad.addColorStop(
    clamp01((plinthTopPx + 42) / h),
    composition.aquifer.archetype === 'laterite'
      ? '#8b4a33'
      : composition.aquifer.archetype === 'alluvial'
        ? '#928064'
        : '#675e55'
  );
  grad.addColorStop(clamp01(aqBotPx / h), '#4c4743');
  grad.addColorStop(0.85, composition.bedrockColorHex);
  grad.addColorStop(1.0, '#1f2024');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Subtle horizontal bedding / basalt flow strata lines
  for (let i = 0; i < 16; i++) {
    const baseY = (i / 16) * h;
    ctx.beginPath();
    ctx.moveTo(0, baseY);
    ctx.lineTo(w, baseY);
    ctx.strokeStyle = i % 2 === 0 ? 'rgba(18, 18, 22, 0.24)' : 'rgba(232, 218, 198, 0.14)';
    ctx.lineWidth = i % 3 === 0 ? 2.8 : 1.6;
    ctx.stroke();
  }

  // Weathered sub-soil & vadose jointing texture between datum break and water table
  const vadoseTop = Math.max(0, plinthTopPx);
  const vadoseBot = Math.max(vadoseTop + 16, Math.round(meanWtPx));
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, vadoseTop, w, vadoseBot - vadoseTop);
  ctx.clip();
  if (
    composition.aquifer.archetype === 'fractured_basalt' ||
    composition.aquifer.archetype === 'crystalline'
  ) {
    ctx.strokeStyle = 'rgba(20, 22, 28, 0.24)';
    ctx.lineWidth = 2;
    for (let x = 22; x < w; x += 36) {
      ctx.beginPath();
      ctx.moveTo(x + (seeded01(x) - 0.5) * 5, vadoseTop);
      ctx.lineTo(x + (seeded01(x * 1.7) - 0.5) * 8, vadoseBot);
      ctx.stroke();
    }
  } else {
    ctx.strokeStyle = 'rgba(235, 222, 198, 0.18)';
    ctx.lineWidth = 1.6;
    for (let x = -40; x < w + 40; x += 28) {
      ctx.beginPath();
      ctx.moveTo(x, vadoseTop);
      ctx.lineTo(x + 32, vadoseBot);
      ctx.stroke();
    }
  }
  ctx.restore();

  // 2. Saturated Aquifer Horizon Band (top conforms per-column to evaluateWaterTableY!)
  if (visibility.aquifer && composition.hasAquifer) {
    const aqHeight = Math.max(20, aqBotPx - meanWtPx);
    const aqGrad = ctx.createLinearGradient(0, Math.min(...wtPxBySample), 0, aqBotPx);
    aqGrad.addColorStop(0, 'rgba(14, 165, 233, 0.72)');
    aqGrad.addColorStop(0.45, 'rgba(3, 105, 161, 0.76)');
    aqGrad.addColorStop(1, 'rgba(12, 74, 110, 0.68)');

    ctx.save();
    ctx.beginPath();
    for (let i = 0; i < colSamples; i++) {
      const px = Math.min(w, i * sampleStepPx);
      const py = wtPxBySample[i];
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.lineTo(w, aqBotPx);
    ctx.lineTo(0, aqBotPx);
    ctx.closePath();
    ctx.fillStyle = aqGrad;
    ctx.fill();

    // Archetype-specific hydrogeological graphic texture inside the aquifer band
    ctx.clip();
    const arch = composition.aquifer.archetype;
    if (arch === 'alluvial' || arch === 'laterite') {
      for (let i = 0; i < 200; i++) {
        const px = seeded01(i * 3.1) * w;
        const py = meanWtPx + seeded01(i * 7.3) * aqHeight;
        const rx = 3 + seeded01(i * 11.7) * 7;
        const ry = 2 + seeded01(i * 5.9) * 3.5;
        ctx.fillStyle =
          i % 3 === 0
            ? 'rgba(186, 230, 253, 0.34)'
            : i % 2 === 0
              ? 'rgba(226, 206, 172, 0.28)'
              : 'rgba(7, 89, 133, 0.42)';
        ctx.beginPath();
        ctx.ellipse(px, py, rx, ry, seeded01(i) * 0.5, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (arch === 'gondwana_sedimentary') {
      ctx.strokeStyle = 'rgba(186, 230, 253, 0.38)';
      ctx.lineWidth = 2;
      for (let x = -60; x < w + 60; x += 26) {
        ctx.beginPath();
        ctx.moveTo(x, meanWtPx - 12);
        ctx.lineTo(x + 48, aqBotPx + 6);
        ctx.stroke();
      }
    } else {
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.62)';
      ctx.lineWidth = 2.2;
      for (let i = 0; i < 24; i++) {
        const sx = (i + 0.5) * (w / 24) + (seeded01(i * 4.3) - 0.5) * 16;
        ctx.beginPath();
        ctx.moveTo(sx, meanWtPx - 8);
        ctx.lineTo(sx + (seeded01(i * 8.1) - 0.5) * 24, meanWtPx + aqHeight * 0.48);
        ctx.lineTo(sx + (seeded01(i * 13.7) - 0.5) * 30, aqBotPx + 4);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // 3. Per-Column Water Table Horizon Line (dashed when schematic/unmeasured, solid when GSDA-measured)
  if (visibility.groundwater && composition.hasGroundwater) {
    ctx.save();
    if (!composition.groundwater.isMeasured) {
      ctx.setLineDash([14, 8]);
    }
    ctx.beginPath();
    for (let i = 0; i < colSamples; i++) {
      const px = Math.min(w, i * sampleStepPx);
      const py = wtPxBySample[i];
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.95)';
    ctx.lineWidth = 4.5;
    ctx.stroke();

    ctx.strokeStyle = 'rgba(224, 242, 254, 0.95)';
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.restore();

    // Hydrogeological inverted-triangle water-table symbols anchored right on the evaluated curve
    ctx.fillStyle = '#e0f2fe';
    for (let x = 64; x < w; x += 160) {
      const sampleIdx = Math.min(colSamples - 1, Math.round(x / sampleStepPx));
      const ty = wtPxBySample[sampleIdx] - 3;
      ctx.beginPath();
      ctx.moveTo(x - 6, ty - 8);
      ctx.lineTo(x + 6, ty - 8);
      ctx.lineTo(x, ty);
      ctx.closePath();
      ctx.fill();
    }
  }

  // 4. Visual Mineral Horizons at exact `mineralWorldY(m, mesh.baseThickness)` (identical to 3D mineral meshes!)
  if (visibility.minerals && composition.minerals.length > 0) {
    composition.minerals.forEach((m, idx) => {
      const centerWorldY = mineralWorldY(m, mesh.baseThickness);
      const bandWorldH = Math.max(0.14, mesh.baseThickness * m.thicknessFrac);
      const cy = worldYToPx(centerWorldY);
      const bandPx = Math.max(
        14,
        Math.abs(
          worldYToPx(centerWorldY + bandWorldH * 0.5) - worldYToPx(centerWorldY - bandWorldH * 0.5)
        )
      );

      if (m.geometryKind === 'seam') {
        // Horizontal bedded seam centered strictly at cy = worldYToPx(mineralWorldY(m, baseThickness))
        ctx.fillStyle = m.colorHex;
        ctx.fillRect(0, cy - bandPx * 0.5, w, bandPx);
        ctx.strokeStyle = m.accentHex;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(0, cy - bandPx * 0.5);
        ctx.lineTo(w, cy - bandPx * 0.5);
        ctx.moveTo(0, cy + bandPx * 0.5);
        ctx.lineTo(w, cy + bandPx * 0.5);
        ctx.stroke();
      } else if (m.geometryKind === 'lens') {
        for (let p = 0; p < 5; p++) {
          const lx = (p + 0.5) * (w / 5) + (seeded01(idx * 17 + p) - 0.5) * 40;
          const rx = 50 + seeded01(p * 7 + idx) * 30;
          const ry = bandPx * 0.52;
          ctx.fillStyle = m.colorHex;
          ctx.beginPath();
          ctx.ellipse(lx, cy, rx, ry, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = m.accentHex;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      } else if (m.geometryKind === 'vein' || m.geometryKind === 'lode') {
        for (let p = 0; p < 6; p++) {
          const sx = (p + 0.35) * (w / 6);
          ctx.beginPath();
          ctx.moveTo(sx - 24, cy + bandPx * 0.65);
          ctx.quadraticCurveTo(sx + 10, cy, sx + 40, cy - bandPx * 0.65);
          ctx.strokeStyle = m.colorHex;
          ctx.lineWidth = m.geometryKind === 'lode' ? 13 : 9;
          ctx.lineCap = 'round';
          ctx.stroke();

          ctx.strokeStyle = m.accentHex;
          ctx.lineWidth = 2.6;
          ctx.stroke();
        }
      } else if (m.geometryKind === 'geode') {
        for (let p = 0; p < 12; p++) {
          const gx = (p + 0.5) * (w / 12) + (seeded01(p * 9.3) - 0.5) * 24;
          ctx.fillStyle = m.colorHex;
          ctx.beginPath();
          ctx.arc(gx, cy, 8.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = m.accentHex;
          ctx.beginPath();
          ctx.arc(gx, cy, 4.2, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        // Columnar Deccan Trap Basalt vertical cooling joints centered on cy
        ctx.strokeStyle = 'rgba(15, 17, 22, 0.42)';
        ctx.lineWidth = 2;
        for (let x = 22; x < w; x += 36) {
          ctx.beginPath();
          ctx.moveTo(x, cy - bandPx * 0.8);
          ctx.lineTo(x + (seeded01(x) - 0.5) * 4, cy + bandPx * 0.8);
          ctx.stroke();
        }
      }
    });
  }

  // 5. Deep Bedrock Grain Texture
  const bedTopPx = worldYToPx(mesh.baseThickness * 0.22);
  if (composition.bedrockLabel.toLowerCase().includes('crystalline')) {
    for (let i = 0; i < 220; i++) {
      const gx = seeded01(i * 19.3) * w;
      const gy = bedTopPx + seeded01(i * 6.7) * (h - bedTopPx);
      ctx.fillStyle = i % 2 === 0 ? 'rgba(244, 219, 216, 0.22)' : 'rgba(24, 22, 26, 0.35)';
      ctx.fillRect(gx, gy, 4, 3);
    }
  }

  // 6. Crisp Datum Break Line at y = mesh.baseThickness (True-Scale Terrain Above / Schematic Subsurface Below)
  ctx.save();
  ctx.strokeStyle = 'rgba(248, 250, 252, 0.82)';
  ctx.lineWidth = 2.5;
  ctx.setLineDash([10, 6]);
  ctx.beginPath();
  ctx.moveTo(0, plinthTopPx);
  ctx.lineTo(w, plinthTopPx);
  ctx.stroke();
  ctx.setLineDash([]);

  // Clean subtle schematic stratigraphy stamp centered within each 256px wall quarter, clear of the plinth bevel
  ctx.fillStyle = 'rgba(226, 232, 240, 0.78)';
  ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  for (const centerX of [128, 384, 640, 896]) {
    ctx.fillText('SCHEMATIC · NOT TO VERTICAL SCALE', centerX, h - 28);
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

/** Procedural translucent water surface texture with soft ripples & groundwater flow arrows. */
function buildWaterSurfaceTexture(isSaline: boolean, maxAnisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = isSaline ? '#0e7490' : '#0284c7';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 18; i++) {
    const y = (i / 18) * size;
    ctx.beginPath();
    for (let x = 0; x <= size; x += 8) {
      const wy = y + Math.sin(x * 0.05 + i * 0.9) * 5;
      if (x === 0) ctx.moveTo(x, wy);
      else ctx.lineTo(x, wy);
    }
    ctx.strokeStyle = i % 3 === 0 ? 'rgba(224, 242, 254, 0.42)' : 'rgba(125, 211, 252, 0.24)';
    ctx.lineWidth = i % 3 === 0 ? 2 : 1.2;
    ctx.stroke();
  }

  ctx.strokeStyle = 'rgba(224, 242, 254, 0.58)';
  ctx.lineWidth = 2;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const cx = 42 + c * 84;
      const cy = 42 + r * 84;
      ctx.beginPath();
      ctx.moveTo(cx - 10, cy - 6);
      ctx.lineTo(cx + 4, cy);
      ctx.lineTo(cx - 10, cy + 6);
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.min(4, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

/** Builds a sculpted 3D groundwater volume (deterministic relief-coupled water table + curtains + meniscus rim). */
function buildGroundwaterVolumeGroup(
  mesh: SolidTerrainMeshData,
  composition: SubsurfaceComposition,
  mode: CompositionMode,
  cutX: number,
  cutZ: number,
  maxAnisotropy: number,
  isSoftwareGl: boolean
): THREE.Group {
  const group = new THREE.Group();
  const half = mesh.worldSize * 0.5;
  const xMin = mode === 'cutaway' ? cutX + 0.012 : -half + 0.04;
  const xMax = half - 0.02;
  const zMin = mode === 'cutaway' ? cutZ + 0.012 : -half + 0.04;
  const zMax = half - 0.02;

  const segs = mode === 'cutaway' ? 16 : isSoftwareGl ? 14 : 22;
  const aqBotY = Math.max(0.24, mesh.baseThickness * composition.aquifer.bottomPlinthFrac);

  // 1. Relief-Coupled Water Table Top Surface (zero noise)
  const topVerts = new Float32Array((segs + 1) * (segs + 1) * 3);
  const topUvs = new Float32Array((segs + 1) * (segs + 1) * 2);
  const topIndices: number[] = [];

  for (let r = 0; r <= segs; r++) {
    const v = r / segs;
    const wz = zMin + v * (zMax - zMin);
    for (let c = 0; c <= segs; c++) {
      const u = c / segs;
      const wx = xMin + u * (xMax - xMin);
      const wy = evaluateWaterTableY(wx, wz, mesh, composition);
      const idx = r * (segs + 1) + c;
      topVerts[idx * 3] = wx;
      topVerts[idx * 3 + 1] = wy;
      topVerts[idx * 3 + 2] = wz;
      topUvs[idx * 2] = u;
      topUvs[idx * 2 + 1] = v;
    }
  }
  for (let r = 0; r < segs; r++) {
    for (let c = 0; c < segs; c++) {
      const a = r * (segs + 1) + c;
      const b = (r + 1) * (segs + 1) + c;
      const d = (r + 1) * (segs + 1) + (c + 1);
      const e = r * (segs + 1) + (c + 1);
      topIndices.push(a, b, d, a, d, e);
    }
  }

  const waterTopGeo = new THREE.BufferGeometry();
  waterTopGeo.setAttribute('position', new THREE.BufferAttribute(topVerts, 3));
  waterTopGeo.setAttribute('uv', new THREE.BufferAttribute(topUvs, 2));
  waterTopGeo.setIndex(topIndices);
  waterTopGeo.computeVertexNormals();

  const waterTex = buildWaterSurfaceTexture(composition.groundwater.isSalineBelt, maxAnisotropy);
  const waterOpacity = mode === 'cutaway' ? 0.44 : mode === 'exploded' ? 0.6 : 0.38;
  const waterTopMat = isSoftwareGl
    ? new THREE.MeshStandardMaterial({
        map: waterTex,
        color: 0xffffff,
        roughness: 0.18,
        metalness: 0.08,
        transparent: true,
        opacity: waterOpacity,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    : new THREE.MeshPhysicalMaterial({
        map: waterTex,
        color: 0xffffff,
        roughness: 0.14,
        metalness: 0.06,
        clearcoat: 0.72,
        clearcoatRoughness: 0.16,
        transparent: true,
        opacity: waterOpacity,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
  const waterTopMesh = new THREE.Mesh(waterTopGeo, waterTopMat);
  waterTopMesh.renderOrder = 4;
  group.add(waterTopMesh);

  // 2. Translucent Water Body Vertical Front Curtains
  const curtainPos: number[] = [];
  const pushCurtainEdge = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => {
    const bot = Math.min(aqBotY, y0 - 0.16, y1 - 0.16);
    curtainPos.push(
      x0, y0, z0, x0, bot, z0, x1, bot, z1,
      x0, y0, z0, x1, bot, z1, x1, y1, z1
    );
  };

  for (let c = 0; c < segs; c++) {
    const i0 = (segs * (segs + 1) + c) * 3;
    const i1 = (segs * (segs + 1) + c + 1) * 3;
    pushCurtainEdge(topVerts[i0], topVerts[i0 + 1], topVerts[i0 + 2], topVerts[i1], topVerts[i1 + 1], topVerts[i1 + 2]);
  }
  for (let r = segs; r > 0; r--) {
    const i0 = (r * (segs + 1) + segs) * 3;
    const i1 = ((r - 1) * (segs + 1) + segs) * 3;
    pushCurtainEdge(topVerts[i0], topVerts[i0 + 1], topVerts[i0 + 2], topVerts[i1], topVerts[i1 + 1], topVerts[i1 + 2]);
  }
  if (mode !== 'cutaway') {
    for (let c = segs; c > 0; c--) {
      const i0 = c * 3;
      const i1 = (c - 1) * 3;
      pushCurtainEdge(topVerts[i0], topVerts[i0 + 1], topVerts[i0 + 2], topVerts[i1], topVerts[i1 + 1], topVerts[i1 + 2]);
    }
    for (let r = 0; r < segs; r++) {
      const i0 = r * (segs + 1) * 3;
      const i1 = (r + 1) * (segs + 1) * 3;
      pushCurtainEdge(topVerts[i0], topVerts[i0 + 1], topVerts[i0 + 2], topVerts[i1], topVerts[i1 + 1], topVerts[i1 + 2]);
    }
  }

  const curtainGeo = new THREE.BufferGeometry();
  curtainGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(curtainPos), 3));
  curtainGeo.computeVertexNormals();
  const curtainMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(composition.groundwater.waterColorHex),
    roughness: 0.22,
    metalness: 0.08,
    transparent: true,
    opacity: mode === 'cutaway' ? 0.28 : 0.22,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const curtainMesh = new THREE.Mesh(curtainGeo, curtainMat);
  curtainMesh.renderOrder = 3;
  group.add(curtainMesh);

  // 3. Meniscus Rim Line along outer water perimeter & interior cutaway rock contact
  const rimPts: THREE.Vector3[] = [];
  for (let c = 0; c <= segs; c++) {
    const i = (segs * (segs + 1) + c) * 3;
    rimPts.push(new THREE.Vector3(topVerts[i], topVerts[i + 1] + 0.012, topVerts[i + 2]));
  }
  for (let r = segs - 1; r >= 0; r--) {
    const i = (r * (segs + 1) + segs) * 3;
    rimPts.push(new THREE.Vector3(topVerts[i], topVerts[i + 1] + 0.012, topVerts[i + 2]));
  }
  const rimLine = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(rimPts),
    new THREE.LineBasicMaterial({ color: 0xe0f2fe, transparent: true, opacity: 0.94 })
  );
  rimLine.renderOrder = 5;
  group.add(rimLine);

  if (mode === 'cutaway') {
    const wallContactPts: THREE.Vector3[] = [];
    for (let r = segs; r >= 0; r--) {
      const i = r * (segs + 1) * 3;
      wallContactPts.push(new THREE.Vector3(topVerts[i] + 0.01, topVerts[i + 1] + 0.012, topVerts[i + 2]));
    }
    for (let c = 1; c <= segs; c++) {
      const i = c * 3;
      wallContactPts.push(new THREE.Vector3(topVerts[i], topVerts[i + 1] + 0.012, topVerts[i + 2] + 0.01));
    }
    const wallContactLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(wallContactPts),
      new THREE.LineBasicMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.95 })
    );
    wallContactLine.renderOrder = 5;
    group.add(wallContactLine);
  }

  return group;
}

/**
 * Builds a sculpted BufferGeometry aquifer slab whose top surface conforms directly to
 * `evaluateWaterTableY(wx, wz, mesh, composition)` down to `botY` — eliminating any air gap
 * between the saturated aquifer matrix and the water table above.
 */
function buildConformingAquiferSlabGeometry(
  xMin: number,
  xMax: number,
  zMin: number,
  zMax: number,
  botY: number,
  segs: number,
  mesh: SolidTerrainMeshData,
  composition: SubsurfaceComposition
): THREE.BufferGeometry {
  const pos: number[] = [];

  const gridTop = (r: number, c: number): [number, number, number] => {
    const wx = xMin + (c / segs) * (xMax - xMin);
    const wz = zMin + (r / segs) * (zMax - zMin);
    const wy = Math.max(botY + 0.04, evaluateWaterTableY(wx, wz, mesh, composition) - 0.005);
    return [wx, wy, wz];
  };

  // Top conforming surface (+Y) and flat bottom (-Y)
  for (let r = 0; r < segs; r++) {
    for (let c = 0; c < segs; c++) {
      const [x00, y00, z00] = gridTop(r, c);
      const [x10, y10, z10] = gridTop(r + 1, c);
      const [x11, y11, z11] = gridTop(r + 1, c + 1);
      const [x01, y01, z01] = gridTop(r, c + 1);

      pos.push(
        x00, y00, z00, x10, y10, z10, x11, y11, z11,
        x00, y00, z00, x11, y11, z11, x01, y01, z01
      );
      pos.push(
        x00, botY, z00, x11, botY, z11, x10, botY, z10,
        x00, botY, z00, x01, botY, z01, x11, botY, z11
      );
    }
  }

  const pushSide = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number
  ) => {
    pos.push(
      ax, ay, az, ax, botY, az, bx, botY, bz,
      ax, ay, az, bx, botY, bz, bx, by, bz
    );
  };

  // South side (r = segs)
  for (let c = 0; c < segs; c++) {
    const [ax, ay, az] = gridTop(segs, c);
    const [bx, by, bz] = gridTop(segs, c + 1);
    pushSide(ax, ay, az, bx, by, bz);
  }
  // East side (c = segs)
  for (let r = segs; r > 0; r--) {
    const [ax, ay, az] = gridTop(r, segs);
    const [bx, by, bz] = gridTop(r - 1, segs);
    pushSide(ax, ay, az, bx, by, bz);
  }
  // North side (r = 0)
  for (let c = segs; c > 0; c--) {
    const [ax, ay, az] = gridTop(0, c);
    const [bx, by, bz] = gridTop(0, c - 1);
    pushSide(ax, ay, az, bx, by, bz);
  }
  // West side (c = 0)
  for (let r = 0; r < segs; r++) {
    const [ax, ay, az] = gridTop(r, 0);
    const [bx, by, bz] = gridTop(r + 1, 0);
    pushSide(ax, ay, az, bx, by, bz);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds composite 3D Aquifer Formation geometry:
 * - Conforming saturated aquifer stratum body (top vertices follow `evaluateWaterTableY`, zero air gap)
 * - Archetype-specific hydrogeological conduits
 * - Monitoring piezometer placed strictly inside intact solid rock (`computePiezometerPosition`)
 */
function buildAquiferFormationGroup(
  mesh: SolidTerrainMeshData,
  composition: SubsurfaceComposition,
  mode: CompositionMode,
  cutX: number,
  cutZ: number
): THREE.Group {
  const group = new THREE.Group();
  const half = mesh.worldSize * 0.5;
  const xMin = mode === 'cutaway' ? cutX + 0.04 : -half + 0.2;
  const xMax = half - 0.06;
  const zMin = mode === 'cutaway' ? cutZ + 0.04 : -half + 0.2;
  const zMax = half - 0.06;
  const spanX = Math.max(0.5, xMax - xMin);
  const spanZ = Math.max(0.5, zMax - zMin);
  const cx = (xMin + xMax) * 0.5;
  const cz = (zMin + zMax) * 0.5;

  const botY = Math.max(0.22, mesh.baseThickness * composition.aquifer.bottomPlinthFrac);
  const centerTopY = evaluateWaterTableY(cx, cz, mesh, composition);
  const midY = (centerTopY + botY) * 0.5;
  const thick = Math.max(0.18, centerTopY - botY);

  const conduitColor = new THREE.Color(composition.aquifer.conduitColorHex);
  const aquiferColor = new THREE.Color(composition.aquifer.colorHex);

  // 1. Conforming Saturated Porous Aquifer Matrix (top conforms flush to evaluateWaterTableY — zero air gap!)
  const slabGeo = buildConformingAquiferSlabGeometry(
    xMin,
    xMax,
    zMin,
    zMax,
    botY,
    mode === 'cutaway' ? 12 : 14,
    mesh,
    composition
  );
  const slabMesh = new THREE.Mesh(
    slabGeo,
    new THREE.MeshStandardMaterial({
      color: aquiferColor,
      roughness: 0.72,
      metalness: 0.06,
      transparent: true,
      opacity: mode === 'cutaway' ? 0.34 : 0.28,
      depthWrite: false,
    })
  );
  slabMesh.renderOrder = 2;
  group.add(slabMesh);

  // 2. Archetype-Specific 3D Hydrogeological Structures
  const arch = composition.aquifer.archetype;
  if (arch === 'fractured_basalt' || arch === 'crystalline') {
    const conduitMat = new THREE.MeshStandardMaterial({
      color: conduitColor,
      emissive: aquiferColor,
      emissiveIntensity: 0.42,
      roughness: 0.24,
      metalness: 0.15,
    });
    const veinCount = mode === 'cutaway' ? 5 : 8;
    for (let i = 0; i < veinCount; i++) {
      const t = (i + 0.5) / veinCount;
      const p0x = xMin + 0.15;
      const p0z = zMin + t * (spanZ - 0.3) + 0.15;
      const p1x = cx + (seeded01(i * 7.1) - 0.5) * spanX * 0.35;
      const p1z = cz + (seeded01(i * 5.9) - 0.5) * spanZ * 0.45;
      const p2x = xMax - 0.12;
      const p2z = zMin + (1 - t * 0.65) * (spanZ - 0.3) + 0.15;

      const yAt = (wx: number, wz: number, frac: number) => {
        const localTop = evaluateWaterTableY(wx, wz, mesh, composition) - 0.06;
        return botY + Math.max(0.05, localTop - botY) * frac;
      };

      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(p0x, yAt(p0x, p0z, 0.35 + seeded01(i * 3.7) * 0.35), p0z),
        new THREE.Vector3(p1x, yAt(p1x, p1z, 0.35 + seeded01(i * 11.3) * 0.35), p1z),
        new THREE.Vector3(p2x, yAt(p2x, p2z, 0.35 + seeded01(i * 13.1) * 0.35), p2z),
      ]);
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 16, 0.04, 7, false), conduitMat);
      group.add(tube);
    }
  } else if (arch === 'alluvial' || arch === 'laterite') {
    const count = mode === 'cutaway' ? 36 : 64;
    const pocketGeo = new THREE.IcosahedronGeometry(0.11, 0);
    const pocketMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.32,
      metalness: 0.08,
      transparent: true,
      opacity: 0.78,
    });
    const inst = new THREE.InstancedMesh(pocketGeo, pocketMat, count);
    const dummy = new THREE.Object3D();
    const colorTmp = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const px = xMin + 0.2 + seeded01(i * 4.1) * (spanX - 0.4);
      const pz = zMin + 0.2 + seeded01(i * 6.3) * (spanZ - 0.4);
      const localTop = evaluateWaterTableY(px, pz, mesh, composition) - 0.06;
      const py = botY + 0.05 + seeded01(i * 9.7) * Math.max(0.06, localTop - botY - 0.06);
      dummy.position.set(px, py, pz);
      dummy.rotation.set(seeded01(i) * Math.PI, seeded01(i * 2) * Math.PI, 0);
      const sx = 0.85 + seeded01(i * 13.3) * 0.85;
      const sy = 0.45 + seeded01(i * 5.1) * 0.32;
      dummy.scale.set(sx, sy, sx * 0.9);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
      colorTmp.setHex(
        i % 3 === 0 ? 0x38bdf8 : i % 2 === 0 ? 0x0ea5e9 : arch === 'laterite' ? 0xb45309 : 0xc2b28f
      );
      inst.setColorAt(i, colorTmp);
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.computeBoundingSphere();
    group.add(inst);
  } else {
    const layerCount = 3;
    for (let l = 0; l < layerCount; l++) {
      const ly = botY + ((l + 0.5) / layerCount) * thick;
      const band = new THREE.Mesh(
        new THREE.BoxGeometry(spanX - 0.16, thick * 0.18, spanZ - 0.16),
        new THREE.MeshStandardMaterial({
          color: l % 2 === 0 ? conduitColor : aquiferColor,
          roughness: 0.45,
          metalness: 0.08,
          transparent: true,
          opacity: 0.55,
        })
      );
      band.position.set(cx, ly, cz);
      group.add(band);
    }
  }

  // 3. Monitoring Piezometer Column anchored strictly inside intact solid rock (`x < cutX && z < cutZ` in cutaway)
  if (mode === 'cutaway' || mode === 'xray') {
    const piezo = computePiezometerPosition(mesh, composition, cutX, cutZ, mode);
    const wellH = Math.max(0.5, piezo.surfaceY - botY + 0.12);

    const wellGroup = new THREE.Group();
    const pipe = new THREE.Mesh(
      new THREE.CylinderGeometry(0.052, 0.052, wellH, 10),
      new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.34, metalness: 0.72 })
    );
    pipe.position.set(piezo.x, botY + wellH * 0.5, piezo.z);
    wellGroup.add(pipe);

    const ringMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.3, metalness: 0.8 });
    for (const frac of [0.35, 0.72]) {
      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.068, 0.04, 10), ringMat);
      band.position.set(piezo.x, botY + wellH * frac, piezo.z);
      wellGroup.add(band);
    }

    const wtRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.16, 0.03, 8, 20),
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0284c7,
        emissiveIntensity: 0.6,
        roughness: 0.2,
        metalness: 0.2,
      })
    );
    wtRing.rotation.x = Math.PI / 2;
    wtRing.position.set(piezo.x, piezo.waterTableY + 0.02, piezo.z);
    wellGroup.add(wtRing);

    // Wellhead collar anchored flush to `groundHeightAt(piezo.x, piezo.z)`
    const cap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.09, 0.12, 10),
      new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.28, metalness: 0.35 })
    );
    cap.position.set(piezo.x, piezo.surfaceY + 0.06, piezo.z);
    wellGroup.add(cap);

    group.add(wellGroup);
  }

  return group;
}

/**
 * Builds composite 3D procedural Mineral Deposits & Ore Formations at the exact world-Y returned
 * by `mineralWorldY(spec, mesh.baseThickness)` — identical to the geological wall stripes.
 * Multiple seams are staggered in horizontal X/Z bench footprints ONLY (never overriding Y).
 */
function buildMineralDepositsGroup(
  mesh: SolidTerrainMeshData,
  composition: SubsurfaceComposition,
  mode: CompositionMode,
  cutX: number,
  cutZ: number
): THREE.Group {
  const group = new THREE.Group();
  const half = mesh.worldSize * 0.5;
  const xMin = mode === 'cutaway' ? cutX + 0.06 : -half + 0.45;
  const xMax = half - 0.12;
  const zMin = mode === 'cutaway' ? cutZ + 0.06 : -half + 0.45;
  const zMax = half - 0.12;
  const spanX = Math.max(0.6, xMax - xMin);
  const spanZ = Math.max(0.6, zMax - zMin);
  const cx = (xMin + xMax) * 0.5;
  const cz = (zMin + zMax) * 0.5;

  const waterTableBaseY = mesh.baseThickness * composition.groundwater.waterTablePlinthFrac;
  let seamStepIdx = 0;

  composition.minerals.forEach((spec: MineralFormationSpec, mIdx: number) => {
    // Single source of truth for vertical depth — matches buildDynamicStrataTexture identically
    const targetY =
      mode === 'exploded'
        ? 0.24 + mIdx * 0.16
        : mineralWorldY(spec, mesh.baseThickness);
    const thick = Math.max(0.16, mesh.baseThickness * spec.thicknessFrac);

    const embedInCutawayWall = mode === 'cutaway' && targetY > waterTableBaseY - 0.04;

    const primaryMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(spec.colorHex),
      emissive: spec.emissiveHex ? new THREE.Color(spec.emissiveHex) : new THREE.Color(0x000000),
      emissiveIntensity: spec.emissiveHex ? 0.36 : 0,
      roughness: spec.roughness,
      metalness: spec.metalness,
    });

    const accentMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(spec.accentHex),
      emissive: spec.emissiveHex ? new THREE.Color(spec.emissiveHex) : new THREE.Color(0x000000),
      emissiveIntensity: spec.emissiveHex ? 0.22 : 0,
      roughness: Math.max(0.14, spec.roughness - 0.22),
      metalness: Math.min(0.92, spec.metalness + 0.25),
    });

    const formationGroup = new THREE.Group();

    if (spec.geometryKind === 'seam') {
      // Stagger multiple seams in horizontal X/Z bench extent ONLY — keep Y strictly at targetY!
      const step = seamStepIdx++;
      const benchScale = mode === 'cutaway' ? (step === 0 ? 0.94 : 0.58) : 0.94;
      const benchW = spanX * benchScale;
      const benchD = spanZ * benchScale;
      const benchCX = mode === 'cutaway' ? xMin + benchW * 0.5 : cx;
      const benchCZ = mode === 'cutaway' ? zMin + benchD * 0.5 : cz;
      const seamH = Math.max(0.2, thick);

      const mainSlab = new THREE.Mesh(new THREE.BoxGeometry(benchW, seamH, benchD), primaryMat);
      mainSlab.position.set(benchCX, targetY, benchCZ);
      formationGroup.add(mainSlab);

      const rimStrip = new THREE.Mesh(
        new THREE.BoxGeometry(benchW + 0.03, seamH * 0.2, benchD + 0.03),
        accentMat
      );
      rimStrip.position.set(benchCX, targetY + seamH * 0.5, benchCZ);
      formationGroup.add(rimStrip);

      const chunkCount = mode === 'cutaway' ? 6 : 10;
      for (let i = 0; i < chunkCount; i++) {
        const w = 0.32 + seeded01(mIdx * 13 + i) * 0.38;
        const d = 0.28 + seeded01(mIdx * 19 + i) * 0.34;
        const h = seamH * (0.75 + seeded01(i * 5) * 0.35);
        const block = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), i % 2 === 0 ? accentMat : primaryMat);
        block.position.set(
          xMin + 0.22 + seeded01(i * 7.3 + mIdx) * Math.max(0.3, benchW - 0.32),
          targetY,
          zMin + 0.22 + seeded01(i * 11.9 + mIdx) * Math.max(0.3, benchD - 0.32)
        );
        block.rotation.y = (seeded01(i * 2.3) - 0.5) * 0.35;
        formationGroup.add(block);
      }
    } else if (spec.geometryKind === 'lens') {
      if (embedInCutawayWall) {
        const wallLedges = 4;
        for (let i = 0; i < wallLedges; i++) {
          const t = (i + 0.5) / wallLedges;
          const podZ = new THREE.Mesh(new THREE.DodecahedronGeometry(0.42 + seeded01(i * 3.1) * 0.14, 1), primaryMat);
          podZ.scale.set(1.5, 0.34, 0.52);
          podZ.position.set(xMin + t * (spanX - 0.5) + 0.25, targetY, cutZ + 0.08);
          formationGroup.add(podZ);

          const podX = new THREE.Mesh(new THREE.DodecahedronGeometry(0.42 + seeded01(i * 6.7) * 0.14, 1), primaryMat);
          podX.scale.set(0.52, 0.34, 1.5);
          podX.position.set(cutX + 0.08, targetY, zMin + t * (spanZ - 0.5) + 0.25);
          formationGroup.add(podX);
        }
        const nodCount = 12;
        const nodules = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(0.1, 0), accentMat, nodCount);
        const dummy = new THREE.Object3D();
        for (let i = 0; i < nodCount; i++) {
          const onZ = i % 2 === 0;
          const t = (Math.floor(i / 2) + 0.4) / (nodCount / 2);
          dummy.position.set(
            onZ ? xMin + 0.2 + t * (spanX - 0.4) : cutX + 0.15,
            targetY,
            onZ ? cutZ + 0.15 : zMin + 0.2 + t * (spanZ - 0.4)
          );
          dummy.rotation.set(seeded01(i) * Math.PI, seeded01(i * 3) * Math.PI, 0);
          dummy.scale.set(1.1, 0.72, 1.1);
          dummy.updateMatrix();
          nodules.setMatrixAt(i, dummy.matrix);
        }
        nodules.instanceMatrix.needsUpdate = true;
        nodules.computeBoundingSphere();
        formationGroup.add(nodules);
      } else {
        const podCount = mode === 'cutaway' ? 4 : 6;
        for (let i = 0; i < podCount; i++) {
          const pod = new THREE.Mesh(new THREE.DodecahedronGeometry(0.54 + seeded01(i * 3.7) * 0.22, 1), primaryMat);
          pod.scale.set(1.35, 0.34, 1.15);
          pod.position.set(
            xMin + 0.45 + seeded01(i * 8.1 + mIdx) * Math.max(0.4, spanX - 0.9),
            targetY,
            zMin + 0.45 + seeded01(i * 12.7 + mIdx) * Math.max(0.4, spanZ - 0.9)
          );
          formationGroup.add(pod);
        }
      }
    } else if (spec.geometryKind === 'lode') {
      // Grounded metallic ore lodes centered strictly at targetY = mineralWorldY(spec, baseThickness)
      const clusterCount = mode === 'cutaway' ? 7 : 10;
      for (let i = 0; i < clusterCount; i++) {
        const bx =
          mode === 'cutaway'
            ? xMin + spanX * (0.28 + seeded01(i * 5.3 + mIdx * 11) * 0.64)
            : xMin + 0.4 + seeded01(i * 5.3 + mIdx * 11) * Math.max(0.5, spanX - 0.8);
        const bz =
          mode === 'cutaway'
            ? zMin + spanZ * (0.28 + seeded01(i * 9.7 + mIdx * 7) * 0.64)
            : zMin + 0.4 + seeded01(i * 9.7 + mIdx * 7) * Math.max(0.5, spanZ - 0.8);

        const core = new THREE.Mesh(new THREE.DodecahedronGeometry(0.36 + seeded01(i * 4.1) * 0.18, 0), primaryMat);
        core.scale.set(1.2, 0.78, 1.1);
        core.position.set(bx, targetY, bz);
        core.rotation.set(seeded01(i) * 1.2, seeded01(i * 2) * 2.1, 0.3);
        formationGroup.add(core);

        for (let k = 0; k < 2; k++) {
          const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.16 + k * 0.04, 0), accentMat);
          crystal.position.set(
            bx + (k === 0 ? 0.22 : -0.18),
            targetY + (k === 0 ? 0.14 : -0.1),
            bz + (k === 0 ? 0.16 : -0.14)
          );
          crystal.rotation.set(0.4 + k, 0.9 * i, 0.3);
          formationGroup.add(crystal);
        }
      }
    } else if (spec.geometryKind === 'vein') {
      const veinCount = mode === 'cutaway' ? 4 : 6;
      for (let i = 0; i < veinCount; i++) {
        const t = (i + 0.5) / veinCount;
        const start = new THREE.Vector3(xMin + 0.12, Math.max(0.24, targetY - thick * 0.45), zMin + t * (spanZ - 0.4) + 0.2);
        const mid = new THREE.Vector3(
          cx + (seeded01(i * 7.7 + mIdx) - 0.5) * spanX * 0.35,
          targetY,
          cz + (seeded01(i * 4.9 + mIdx) - 0.5) * spanZ * 0.35
        );
        const end = new THREE.Vector3(
          xMax - 0.14,
          Math.min(waterTableBaseY - 0.08, targetY + thick * 0.45),
          zMin + (1 - t * 0.5) * (spanZ - 0.4) + 0.2
        );
        const curve = new THREE.CatmullRomCurve3([start, mid, end]);
        const veinMesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 14, 0.095, 7, false), primaryMat);
        formationGroup.add(veinMesh);

        for (const frac of [0.28, 0.58, 0.84]) {
          const pt = curve.getPoint(frac);
          const node = new THREE.Mesh(new THREE.OctahedronGeometry(0.15, 0), accentMat);
          node.position.copy(pt);
          node.rotation.set(frac * 3, i * 1.4, 0.5);
          formationGroup.add(node);
        }
      }
    } else if (spec.geometryKind === 'geode') {
      const geodeCount = mode === 'cutaway' ? 7 : 11;
      for (let i = 0; i < geodeCount; i++) {
        const gx = xMin + 0.3 + seeded01(i * 8.3 + mIdx) * Math.max(0.4, spanX - 0.6);
        const gz = zMin + 0.3 + seeded01(i * 5.7 + mIdx) * Math.max(0.4, spanZ - 0.6);

        const rim = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.065, 8, 14), primaryMat);
        rim.position.set(gx, targetY, gz);
        rim.rotation.set(Math.PI * 0.35, i * 0.8, 0.2);
        formationGroup.add(rim);

        const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.15, 0), accentMat);
        crystal.position.set(gx, targetY, gz);
        crystal.rotation.set(0.6, i * 1.1, 0.4);
        formationGroup.add(crystal);
      }
    } else {
      // Hexagonal Columnar Deccan Trap Basalt host columns centered at targetY
      const colGeo = new THREE.CylinderGeometry(0.27, 0.29, 1.0, 6);
      const count = mode === 'cutaway' ? 20 : 26;
      const inst = new THREE.InstancedMesh(colGeo, primaryMat, count);
      const dummy = new THREE.Object3D();
      const tint = new THREE.Color();
      for (let i = 0; i < count; i++) {
        const colH = Math.max(0.32, thick * (1.4 + seeded01(i * 5.7) * 0.8));
        const bx = xMin + 0.32 + seeded01(i * 7.3) * Math.max(0.4, spanX - 0.64);
        const bz = zMin + 0.32 + seeded01(i * 11.1) * Math.max(0.4, spanZ - 0.64);
        dummy.position.set(bx, Math.max(0.22 + colH * 0.5, targetY), bz);
        dummy.rotation.set(0, (i % 6) * (Math.PI / 6), 0);
        dummy.scale.set(0.88 + seeded01(i * 3.1) * 0.3, colH, 0.88 + seeded01(i * 3.1) * 0.3);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
        tint.setHex(i % 4 === 0 ? 0x676d7a : i % 2 === 0 ? 0x4f535e : 0x3f424c);
        inst.setColorAt(i, tint);
      }
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      inst.computeBoundingSphere();
      formationGroup.add(inst);
    }

    group.add(formationGroup);
  });

  return group;
}

/**
 * Builds the complete 3D Geological & Hydrogeological Terrain Assembly according to the active
 * composition mode ('cutaway' | 'solid' | 'xray' | 'exploded') and subsurface layer toggles.
 */
export function buildComposedTerrainAssembly(params: {
  solidMesh: SolidTerrainMeshData;
  surfaceTex: THREE.CanvasTexture;
  composition: SubsurfaceComposition;
  mode: CompositionMode;
  visibility: SubsurfaceLayerVisibility;
  showWireframe: boolean;
  isSoftwareGl: boolean;
  maxAnisotropy: number;
}): {
  root: THREE.Group;
  topMesh: THREE.Mesh;
  surfaceLiftY: number;
  cutWorldX: number;
  cutWorldZ: number;
} {
  const {
    solidMesh,
    surfaceTex,
    composition,
    mode,
    visibility,
    showWireframe,
    isSoftwareGl,
    maxAnisotropy,
  } = params;

  const root = new THREE.Group();
  const half = solidMesh.worldSize * 0.5;
  const safeCutFrac = computeSafeCutFraction(solidMesh.worldSize, solidMesh.resolution);
  const cutaway = buildCutawayTerrainGeometry(solidMesh, safeCutFrac);

  const createFullTopGeo = () => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(solidMesh.topPositions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(solidMesh.topUvs, 2));
    geo.setIndex(new THREE.BufferAttribute(solidMesh.topIndices, 1));
    geo.computeVertexNormals();
    return geo;
  };

  let raycastTopMesh: THREE.Mesh;
  let surfaceLiftY = 0;

  if (mode === 'cutaway') {
    const outerStrataTex = buildDynamicStrataTexture(
      solidMesh,
      composition,
      visibility,
      maxAnisotropy,
      (u) => outerWallCoordAtU(u, solidMesh.worldSize)
    );
    const innerStrataTex = buildDynamicStrataTexture(
      solidMesh,
      composition,
      visibility,
      maxAnisotropy,
      (u) => innerWallCoordAtU(u, solidMesh.worldSize, cutaway.cutWorldX, cutaway.cutWorldZ)
    );

    // 1. Cutaway Top Sculpted Surface (true-scale DEM relief)
    const cutTopGeo = new THREE.BufferGeometry();
    cutTopGeo.setAttribute('position', new THREE.BufferAttribute(cutaway.cutTopPositions, 3));
    cutTopGeo.setAttribute('uv', new THREE.BufferAttribute(cutaway.cutTopUvs, 2));
    cutTopGeo.setIndex(new THREE.BufferAttribute(cutaway.cutTopIndices, 1));
    cutTopGeo.computeVertexNormals();

    const cutTopMesh = new THREE.Mesh(
      cutTopGeo,
      new THREE.MeshStandardMaterial({
        map: surfaceTex,
        roughness: 0.84,
        metalness: 0.03,
      })
    );
    cutTopMesh.castShadow = !isSoftwareGl;
    cutTopMesh.receiveShadow = !isSoftwareGl;
    root.add(cutTopMesh);
    raycastTopMesh = cutTopMesh;

    // 2. Cutaway Outer + Exposed Interior Cross-Section Walls (each with exact per-column waterlines)
    const outerWallGeo = new THREE.BufferGeometry();
    outerWallGeo.setAttribute('position', new THREE.BufferAttribute(cutaway.cutOuterWallPositions, 3));
    outerWallGeo.setAttribute('normal', new THREE.BufferAttribute(cutaway.cutOuterWallNormals, 3));
    outerWallGeo.setAttribute('uv', new THREE.BufferAttribute(cutaway.cutOuterWallUvs, 2));
    const outerWallMesh = new THREE.Mesh(
      outerWallGeo,
      new THREE.MeshStandardMaterial({
        map: outerStrataTex,
        roughness: 0.86,
        metalness: 0.06,
      })
    );
    outerWallMesh.castShadow = !isSoftwareGl;
    outerWallMesh.receiveShadow = !isSoftwareGl;
    root.add(outerWallMesh);

    const innerWallGeo = new THREE.BufferGeometry();
    innerWallGeo.setAttribute('position', new THREE.BufferAttribute(cutaway.cutInnerWallPositions, 3));
    innerWallGeo.setAttribute('normal', new THREE.BufferAttribute(cutaway.cutInnerWallNormals, 3));
    innerWallGeo.setAttribute('uv', new THREE.BufferAttribute(cutaway.cutInnerWallUvs, 2));
    const innerWallMesh = new THREE.Mesh(
      innerWallGeo,
      new THREE.MeshStandardMaterial({
        map: innerStrataTex,
        roughness: 0.86,
        metalness: 0.06,
      })
    );
    innerWallMesh.receiveShadow = !isSoftwareGl;
    root.add(innerWallMesh);

    // 3. Exposed Bedrock Floor strictly inside the SE Cutaway Cavity (offset from inner walls to prevent Z-fighting)
    const cavityW = Math.max(0.05, half - cutaway.cutWorldX - 0.004);
    const cavityD = Math.max(0.05, half - cutaway.cutWorldZ - 0.004);
    const bedrockFloor = new THREE.Mesh(
      new THREE.BoxGeometry(cavityW, 0.2, cavityD),
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(composition.bedrockColorHex),
        roughness: 0.9,
        metalness: 0.08,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      })
    );
    bedrockFloor.position.set(
      cutaway.cutWorldX + 0.004 + cavityW * 0.5,
      0.1,
      cutaway.cutWorldZ + 0.004 + cavityD * 0.5
    );
    bedrockFloor.receiveShadow = !isSoftwareGl;
    root.add(bedrockFloor);

    // 4. L-Shaped Bottom Cap covering ONLY the intact 3 quadrants (zero overlap with SE bedrockFloor!)
    const botGeo = new THREE.BufferGeometry();
    botGeo.setAttribute('position', new THREE.BufferAttribute(cutaway.cutBottomPositions, 3));
    botGeo.setAttribute('normal', new THREE.BufferAttribute(cutaway.cutBottomNormals, 3));
    botGeo.setAttribute('uv', new THREE.BufferAttribute(cutaway.cutBottomUvs, 2));
    root.add(
      new THREE.Mesh(
        botGeo,
        new THREE.MeshStandardMaterial({
          color: 0x262628,
          roughness: 0.9,
          metalness: 0.1,
          polygonOffset: true,
          polygonOffsetFactor: 2,
          polygonOffsetUnits: 2,
        })
      )
    );

    // Crisp horizontal datum-break accent line along the cutaway interior walls at y = baseThickness
    const datumPts = [
      new THREE.Vector3(cutaway.cutWorldX + 0.014, solidMesh.baseThickness, half),
      new THREE.Vector3(cutaway.cutWorldX + 0.014, solidMesh.baseThickness, cutaway.cutWorldZ + 0.014),
      new THREE.Vector3(half, solidMesh.baseThickness, cutaway.cutWorldZ + 0.014),
    ];
    const datumLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(datumPts),
      new THREE.LineBasicMaterial({ color: 0xf8fafc, transparent: true, opacity: 0.82 })
    );
    datumLine.renderOrder = 5;
    root.add(datumLine);

    // Subtle hairline outline of the removed SE corner footprint
    const ghostTopEdges: THREE.Vector3[] = [
      new THREE.Vector3(cutaway.cutWorldX, solidMesh.groundHeightAt(cutaway.cutWorldX, half), half),
      new THREE.Vector3(half, solidMesh.groundHeightAt(half, half), half),
      new THREE.Vector3(half, solidMesh.groundHeightAt(half, cutaway.cutWorldZ), cutaway.cutWorldZ),
    ];
    root.add(
      new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(ghostTopEdges),
        new THREE.LineBasicMaterial({ color: 0x475569, transparent: true, opacity: 0.42 })
      )
    );

    const seTopY = solidMesh.groundHeightAt(half, half);
    root.add(
      new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(half, 0.2, half),
          new THREE.Vector3(half, seTopY, half),
        ]),
        new THREE.LineBasicMaterial({ color: 0x475569, transparent: true, opacity: 0.38 })
      )
    );

    // 5. Exposed 3D Subsurface Formations inside the open SE Cutaway
    if (visibility.minerals && composition.minerals.length > 0) {
      root.add(buildMineralDepositsGroup(solidMesh, composition, 'cutaway', cutaway.cutWorldX, cutaway.cutWorldZ));
    }
    if (visibility.aquifer && composition.hasAquifer) {
      root.add(buildAquiferFormationGroup(solidMesh, composition, 'cutaway', cutaway.cutWorldX, cutaway.cutWorldZ));
    }
    if (visibility.groundwater && composition.hasGroundwater) {
      root.add(
        buildGroundwaterVolumeGroup(
          solidMesh,
          composition,
          'cutaway',
          cutaway.cutWorldX,
          cutaway.cutWorldZ,
          maxAnisotropy,
          isSoftwareGl
        )
      );
    }

    if (showWireframe) {
      const wireMesh = new THREE.Mesh(
        cutTopGeo.clone(),
        new THREE.MeshBasicMaterial({
          color: 0x1e293b,
          wireframe: true,
          transparent: true,
          opacity: 0.24,
          depthWrite: false,
        })
      );
      wireMesh.position.y = 0.008;
      root.add(wireMesh);
    }
  } else if (mode === 'solid') {
    const outerStrataTex = buildDynamicStrataTexture(
      solidMesh,
      composition,
      visibility,
      maxAnisotropy,
      (u) => outerWallCoordAtU(u, solidMesh.worldSize)
    );

    const fullTopGeo = createFullTopGeo();
    const topMesh = new THREE.Mesh(
      fullTopGeo,
      new THREE.MeshStandardMaterial({
        map: surfaceTex,
        roughness: 0.85,
        metalness: 0.03,
      })
    );
    topMesh.castShadow = !isSoftwareGl;
    topMesh.receiveShadow = !isSoftwareGl;
    root.add(topMesh);
    raycastTopMesh = topMesh;

    const wallGeo = new THREE.BufferGeometry();
    wallGeo.setAttribute('position', new THREE.BufferAttribute(solidMesh.wallPositions, 3));
    wallGeo.setAttribute('normal', new THREE.BufferAttribute(solidMesh.wallNormals, 3));
    wallGeo.setAttribute('uv', new THREE.BufferAttribute(solidMesh.wallUvs, 2));
    const wallMesh = new THREE.Mesh(
      wallGeo,
      new THREE.MeshStandardMaterial({
        map: outerStrataTex,
        roughness: 0.86,
        metalness: 0.06,
      })
    );
    wallMesh.castShadow = !isSoftwareGl;
    wallMesh.receiveShadow = !isSoftwareGl;
    root.add(wallMesh);

    const botGeo = new THREE.BufferGeometry();
    botGeo.setAttribute('position', new THREE.BufferAttribute(solidMesh.bottomPositions, 3));
    botGeo.setAttribute('normal', new THREE.BufferAttribute(solidMesh.bottomNormals, 3));
    botGeo.setAttribute('uv', new THREE.BufferAttribute(solidMesh.bottomUvs, 2));
    root.add(
      new THREE.Mesh(
        botGeo,
        new THREE.MeshStandardMaterial({ color: 0x262628, roughness: 0.9, metalness: 0.1 })
      )
    );

    // Conforming perimeter water-table collar line following evaluateWaterTableY (no flat box!)
    if (visibility.groundwater && composition.hasGroundwater) {
      const collarPts: THREE.Vector3[] = [];
      const perimSteps = 64;
      for (let i = 0; i <= perimSteps; i++) {
        const u = i / perimSteps;
        const { x: wx, z: wz } = outerWallCoordAtU(u, solidMesh.worldSize);
        const wy = evaluateWaterTableY(wx, wz, solidMesh, composition);
        const ox = Math.abs(wx) >= half - 1e-4 ? Math.sign(wx) * (half + 0.016) : wx;
        const oz = Math.abs(wz) >= half - 1e-4 ? Math.sign(wz) * (half + 0.016) : wz;
        collarPts.push(new THREE.Vector3(ox, wy, oz));
      }
      const collarLine = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(collarPts),
        new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.95 })
      );
      collarLine.renderOrder = 5;
      root.add(collarLine);
    }

    if (showWireframe) {
      const wireMesh = new THREE.Mesh(
        fullTopGeo.clone(),
        new THREE.MeshBasicMaterial({
          color: 0x1e293b,
          wireframe: true,
          transparent: true,
          opacity: 0.24,
          depthWrite: false,
        })
      );
      wireMesh.position.y = 0.008;
      root.add(wireMesh);
    }
  } else if (mode === 'xray') {
    const fullTopGeo = createFullTopGeo();
    const ghostTop = new THREE.Mesh(
      fullTopGeo,
      new THREE.MeshStandardMaterial({
        map: surfaceTex,
        roughness: 0.6,
        metalness: 0.05,
        transparent: true,
        opacity: 0.34,
        depthWrite: false,
      })
    );
    ghostTop.renderOrder = 6;
    root.add(ghostTop);
    raycastTopMesh = ghostTop;

    const ghostWire = new THREE.Mesh(
      fullTopGeo.clone(),
      new THREE.MeshBasicMaterial({
        color: 0x334155,
        wireframe: true,
        transparent: true,
        opacity: showWireframe ? 0.32 : 0.14,
        depthWrite: false,
      })
    );
    ghostWire.position.y = 0.008;
    ghostWire.renderOrder = 7;
    root.add(ghostWire);

    // Explicitly dispose the temporary BoxGeometry passed to EdgesGeometry (zero GPU memory leak!)
    const tempBoxGeo = new THREE.BoxGeometry(solidMesh.worldSize, solidMesh.baseThickness, solidMesh.worldSize);
    const edgesGeo = new THREE.EdgesGeometry(tempBoxGeo);
    tempBoxGeo.dispose();
    const boxEdges = new THREE.LineSegments(
      edgesGeo,
      new THREE.LineBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.42 })
    );
    boxEdges.position.y = solidMesh.baseThickness * 0.5;
    root.add(boxEdges);

    const basePlate = new THREE.Mesh(
      new THREE.BoxGeometry(solidMesh.worldSize, 0.24, solidMesh.worldSize),
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(composition.bedrockColorHex),
        roughness: 0.88,
        metalness: 0.1,
      })
    );
    basePlate.position.y = 0.12;
    root.add(basePlate);

    if (visibility.minerals && composition.minerals.length > 0) {
      root.add(buildMineralDepositsGroup(solidMesh, composition, 'xray', cutaway.cutWorldX, cutaway.cutWorldZ));
    }
    if (visibility.aquifer && composition.hasAquifer) {
      root.add(buildAquiferFormationGroup(solidMesh, composition, 'xray', cutaway.cutWorldX, cutaway.cutWorldZ));
    }
    if (visibility.groundwater && composition.hasGroundwater) {
      root.add(
        buildGroundwaterVolumeGroup(
          solidMesh,
          composition,
          'xray',
          cutaway.cutWorldX,
          cutaway.cutWorldZ,
          maxAnisotropy,
          isSoftwareGl
        )
      );
    }
  } else {
    // EXPLODED STRATIGRAPHIC CAD STACK (4 vertically separated geological strata plates + 4 corner guide rods)
    const fullTopGeo = createFullTopGeo();

    // 1. Deep Bedrock Base Plate (y = 0 .. 0.40)
    const bedrockSlab = new THREE.Mesh(
      new THREE.BoxGeometry(solidMesh.worldSize, 0.4, solidMesh.worldSize),
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(composition.bedrockColorHex),
        roughness: 0.88,
        metalness: 0.1,
      })
    );
    bedrockSlab.position.y = 0.2;
    root.add(bedrockSlab);

    // 2. Mineral Horizon Plate (seated cleanly at y = 0.88)
    if (visibility.minerals && composition.minerals.length > 0) {
      const mineralPlateGroup = new THREE.Group();
      mineralPlateGroup.position.y = 0.88;
      const mineralTray = new THREE.Mesh(
        new THREE.BoxGeometry(solidMesh.worldSize - 0.16, 0.08, solidMesh.worldSize - 0.16),
        new THREE.MeshStandardMaterial({
          color: 0x3f3c3a,
          roughness: 0.82,
          metalness: 0.12,
          transparent: true,
          opacity: 0.58,
        })
      );
      mineralTray.position.y = 0;
      mineralPlateGroup.add(mineralTray);

      const mineralsObj = buildMineralDepositsGroup(
        solidMesh,
        composition,
        'exploded',
        cutaway.cutWorldX,
        cutaway.cutWorldZ
      );
      mineralPlateGroup.add(mineralsObj);
      root.add(mineralPlateGroup);
    }

    // 3. Groundwater & Aquifer Hydro-Plate (floating cleanly at y = 1.95)
    if ((visibility.groundwater && composition.hasGroundwater) || (visibility.aquifer && composition.hasAquifer)) {
      const aqBotY = Math.max(0.22, solidMesh.baseThickness * composition.aquifer.bottomPlinthFrac);
      const hydroGroup = new THREE.Group();
      hydroGroup.position.y = 1.95 - aqBotY;
      if (visibility.aquifer && composition.hasAquifer) {
        hydroGroup.add(
          buildAquiferFormationGroup(solidMesh, composition, 'exploded', cutaway.cutWorldX, cutaway.cutWorldZ)
        );
      }
      if (visibility.groundwater && composition.hasGroundwater) {
        hydroGroup.add(
          buildGroundwaterVolumeGroup(
            solidMesh,
            composition,
            'exploded',
            cutaway.cutWorldX,
            cutaway.cutWorldZ,
            maxAnisotropy,
            isSoftwareGl
          )
        );
      }
      root.add(hydroGroup);
    }

    // 4. Sculpted Surface Topography Shell (lifted +1.30 above schematic plates)
    surfaceLiftY = 1.3;
    const topMesh = new THREE.Mesh(
      fullTopGeo,
      new THREE.MeshStandardMaterial({
        map: surfaceTex,
        roughness: 0.84,
        metalness: 0.03,
        side: THREE.DoubleSide,
      })
    );
    topMesh.position.y = surfaceLiftY;
    topMesh.castShadow = !isSoftwareGl;
    topMesh.receiveShadow = !isSoftwareGl;
    root.add(topMesh);
    raycastTopMesh = topMesh;

    if (showWireframe) {
      const wireMesh = new THREE.Mesh(
        fullTopGeo.clone(),
        new THREE.MeshBasicMaterial({
          color: 0x1e293b,
          wireframe: true,
          transparent: true,
          opacity: 0.24,
          depthWrite: false,
        })
      );
      wireMesh.position.y = surfaceLiftY + 0.008;
      root.add(wireMesh);
    }

    // 5. Four Slender Architectural Corner Alignment Guide Rods connecting plinth to floating surface
    const rodMat = new THREE.MeshStandardMaterial({
      color: 0x948978,
      roughness: 0.35,
      metalness: 0.65,
    });
    const corners: Array<[number, number]> = [
      [-half + 0.08, -half + 0.08],
      [half - 0.08, -half + 0.08],
      [half - 0.08, half - 0.08],
      [-half + 0.08, half - 0.08],
    ];
    for (const [rx, rz] of corners) {
      const topH = solidMesh.groundHeightAt(rx, rz) + surfaceLiftY;
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, topH, 8), rodMat);
      rod.position.set(rx, topH * 0.5, rz);
      root.add(rod);
    }
  }

  return {
    root,
    topMesh: raycastTopMesh,
    surfaceLiftY,
    cutWorldX: cutaway.cutWorldX,
    cutWorldZ: cutaway.cutWorldZ,
  };
}
