import * as THREE from 'three';
import {
  buildCutawayTerrainGeometry,
  evaluateWaterTableY,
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

/**
 * Generates a rich, data-driven 1024×512 procedural geological cross-section CanvasTexture
 * aligned to the exact world-Y height of the terrain plinth and hills:
 *   - uv.y = 1 (top of canvas, py = 0)  -> maxTopY (highest mountain peak)
 *   - uv.y = baseThickness / maxTopY    -> plinth shoulder (lowest valley elevation)
 *   - uv.y = 0 (bottom of canvas, py=h) -> y = 0 (deep bedrock base)
 */
export function buildDynamicStrataTexture(
  mesh: SolidTerrainMeshData,
  composition: SubsurfaceComposition,
  visibility: SubsurfaceLayerVisibility,
  maxAnisotropy: number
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
  const wtWorldY = mesh.baseThickness * composition.groundwater.waterTablePlinthFrac;
  const aqBotWorldY = mesh.baseThickness * composition.aquifer.bottomPlinthFrac;
  const wtPx = worldYToPx(wtWorldY);
  const aqBotPx = worldYToPx(aqBotWorldY);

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

  // Subtle horizontal bedding / basalt flow strata + vadose rock jointing throughout upper wall
  for (let i = 0; i < 16; i++) {
    const baseY = (i / 16) * h;
    ctx.beginPath();
    for (let x = 0; x <= w; x += 24) {
      const wave = Math.sin(x * 0.016 + i * 2.1) * 4 + Math.cos(x * 0.041 - i) * 1.8;
      if (x === 0) ctx.moveTo(x, baseY + wave);
      else ctx.lineTo(x, baseY + wave);
    }
    ctx.strokeStyle = i % 2 === 0 ? 'rgba(18, 18, 22, 0.28)' : 'rgba(232, 218, 198, 0.16)';
    ctx.lineWidth = i % 3 === 0 ? 3.4 : 1.9;
    ctx.stroke();
  }

  // Distinct weathered sub-soil & vadose jointing texture between surface soil and water table
  const vadoseTop = Math.max(0, plinthTopPx - 28);
  const vadoseBot = Math.max(vadoseTop + 20, wtPx);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, vadoseTop, w, vadoseBot - vadoseTop);
  ctx.clip();
  if (composition.aquifer.archetype === 'fractured_basalt' || composition.aquifer.archetype === 'crystalline') {
    // Vertical columnar cooling joints in upper Deccan Basalt / Crystalline rock
    ctx.strokeStyle = 'rgba(20, 22, 28, 0.24)';
    ctx.lineWidth = 2;
    for (let x = 22; x < w; x += 36) {
      ctx.beginPath();
      ctx.moveTo(x + (seeded01(x) - 0.5) * 6, vadoseTop);
      ctx.lineTo(x + (seeded01(x * 1.7) - 0.5) * 10, vadoseBot);
      ctx.stroke();
    }
  } else {
    // Sedimentary / alluvial cross-bedding stipple in vadose zone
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

  // 2. Saturated Aquifer Horizon Band (when Aquifer layer enabled)
  if (visibility.aquifer && composition.hasAquifer) {
    const aqHeight = Math.max(24, aqBotPx - wtPx);
    const aqGrad = ctx.createLinearGradient(0, wtPx, 0, aqBotPx);
    aqGrad.addColorStop(0, 'rgba(14, 165, 233, 0.72)');
    aqGrad.addColorStop(0.42, 'rgba(3, 105, 161, 0.76)');
    aqGrad.addColorStop(1, 'rgba(12, 74, 110, 0.68)');

    ctx.save();
    ctx.beginPath();
    for (let x = 0; x <= w; x += 16) {
      const wave = Math.sin(x * 0.018) * 5 + Math.cos(x * 0.043) * 2.5;
      if (x === 0) ctx.moveTo(x, wtPx + wave);
      else ctx.lineTo(x, wtPx + wave);
    }
    for (let x = w; x >= 0; x -= 16) {
      const wave = Math.sin(x * 0.015 + 1.4) * 5;
      ctx.lineTo(x, aqBotPx + wave);
    }
    ctx.closePath();
    ctx.fillStyle = aqGrad;
    ctx.fill();

    // Archetype-specific hydrogeological graphic texture inside the aquifer band
    ctx.clip();
    const arch = composition.aquifer.archetype;
    if (arch === 'alluvial' || arch === 'laterite') {
      // Porous sand/gravel pebbles or laterite cavities filled with water
      for (let i = 0; i < 220; i++) {
        const px = seeded01(i * 3.1) * w;
        const py = wtPx + seeded01(i * 7.3) * aqHeight;
        const rx = 3 + seeded01(i * 11.7) * 7;
        const ry = 2 + seeded01(i * 5.9) * 3.5;
        ctx.fillStyle =
          i % 3 === 0 ? 'rgba(186, 230, 253, 0.34)' : i % 2 === 0 ? 'rgba(226, 206, 172, 0.28)' : 'rgba(7, 89, 133, 0.42)';
        ctx.beginPath();
        ctx.ellipse(px, py, rx, ry, seeded01(i) * 0.5, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (arch === 'gondwana_sedimentary') {
      // Inclined porous sandstone cross-beds + karst water seams
      ctx.strokeStyle = 'rgba(186, 230, 253, 0.38)';
      ctx.lineWidth = 2;
      for (let x = -60; x < w + 60; x += 26) {
        ctx.beginPath();
        ctx.moveTo(x, wtPx - 6);
        ctx.lineTo(x + 48, aqBotPx + 6);
        ctx.stroke();
      }
    } else {
      // Fractured Basalt / Crystalline glowing cyan fracture network
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.65)';
      ctx.lineWidth = 2.2;
      for (let i = 0; i < 26; i++) {
        const sx = (i + 0.5) * (w / 26) + (seeded01(i * 4.3) - 0.5) * 18;
        ctx.beginPath();
        ctx.moveTo(sx, wtPx - 4);
        ctx.lineTo(sx + (seeded01(i * 8.1) - 0.5) * 28, wtPx + aqHeight * 0.48);
        ctx.lineTo(sx + (seeded01(i * 13.7) - 0.5) * 34, aqBotPx + 4);
        ctx.stroke();
      }
      // Horizontal vesicular flow contact channels
      for (const frac of [0.33, 0.68]) {
        ctx.beginPath();
        for (let x = 0; x <= w; x += 20) {
          const y = wtPx + aqHeight * frac + Math.sin(x * 0.03 + frac * 9) * 3;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = 'rgba(186, 230, 253, 0.52)';
        ctx.lineWidth = 2.6;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // 3. Crisp Glowing Phreatic Water Table Horizon Line (when Groundwater layer enabled)
  if (visibility.groundwater && composition.hasGroundwater) {
    ctx.beginPath();
    for (let x = 0; x <= w; x += 12) {
      const wave = Math.sin(x * 0.018) * 5 + Math.cos(x * 0.043) * 2.5;
      if (x === 0) ctx.moveTo(x, wtPx + wave);
      else ctx.lineTo(x, wtPx + wave);
    }
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.95)';
    ctx.lineWidth = 5;
    ctx.stroke();

    ctx.strokeStyle = 'rgba(224, 242, 254, 0.95)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Hydrogeological inverted-triangle water-table symbols along the line
    ctx.fillStyle = '#e0f2fe';
    for (let x = 64; x < w; x += 160) {
      const wave = Math.sin(x * 0.018) * 5 + Math.cos(x * 0.043) * 2.5;
      const ty = wtPx + wave - 3;
      ctx.beginPath();
      ctx.moveTo(x - 7, ty - 9);
      ctx.lineTo(x + 7, ty - 9);
      ctx.lineTo(x, ty);
      ctx.closePath();
      ctx.fill();
    }
  }

  // 4. Visual Mineral Horizons / Seams / Ore Lenses on the Cutaway Walls
  if (visibility.minerals && composition.minerals.length > 0) {
    composition.minerals.forEach((m, idx) => {
      const centerWorldY = mesh.baseThickness * (1 - m.depthFrac);
      const bandWorldH = Math.max(0.14, mesh.baseThickness * m.thicknessFrac);
      const cy = worldYToPx(centerWorldY);
      const bandPx = Math.max(14, Math.abs(worldYToPx(centerWorldY + bandWorldH * 0.5) - worldYToPx(centerWorldY - bandWorldH * 0.5)));

      if (m.geometryKind === 'seam') {
        // Continuous bedded seam (Coal / Limestone)
        ctx.beginPath();
        for (let x = 0; x <= w; x += 20) {
          const wave = Math.sin(x * 0.014 + idx * 1.9) * 6;
          if (x === 0) ctx.moveTo(x, cy - bandPx * 0.5 + wave);
          else ctx.lineTo(x, cy - bandPx * 0.5 + wave);
        }
        for (let x = w; x >= 0; x -= 20) {
          const wave = Math.sin(x * 0.014 + idx * 1.9) * 6;
          ctx.lineTo(x, cy + bandPx * 0.5 + wave);
        }
        ctx.closePath();
        ctx.fillStyle = m.colorHex;
        ctx.fill();
        ctx.strokeStyle = m.accentHex;
        ctx.lineWidth = 2;
        ctx.stroke();
      } else if (m.geometryKind === 'lens') {
        // Discontinuous nodular plateau lenses (Bauxite / Silica Sand)
        for (let p = 0; p < 5; p++) {
          const lx = (p + 0.5) * (w / 5) + (seeded01(idx * 17 + p) - 0.5) * 45;
          const ly = cy + (seeded01(idx * 23 + p) - 0.5) * 14;
          const rx = 52 + seeded01(p * 7 + idx) * 34;
          const ry = bandPx * 0.55;
          ctx.fillStyle = m.colorHex;
          ctx.beginPath();
          ctx.ellipse(lx, ly, rx, ry, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = m.accentHex;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      } else if (m.geometryKind === 'vein' || m.geometryKind === 'lode') {
        // Dipping metallic ore veins / lodes (Iron Ore, Manganese, Kyanite, Copper)
        for (let p = 0; p < 6; p++) {
          const sx = (p + 0.35) * (w / 6);
          ctx.beginPath();
          ctx.moveTo(sx - 24, cy + bandPx * 0.9);
          ctx.quadraticCurveTo(sx + 10, cy, sx + 42, cy - bandPx * 0.9);
          ctx.strokeStyle = m.colorHex;
          ctx.lineWidth = m.geometryKind === 'lode' ? 14 : 9;
          ctx.lineCap = 'round';
          ctx.stroke();

          ctx.strokeStyle = m.accentHex;
          ctx.lineWidth = 2.8;
          ctx.stroke();
        }
      } else if (m.geometryKind === 'geode') {
        // Crystalline vug/geode pockets (Zeolites / Fluorite)
        for (let p = 0; p < 12; p++) {
          const gx = (p + 0.5) * (w / 12) + (seeded01(p * 9.3) - 0.5) * 28;
          const gy = cy + (seeded01(p * 4.7) - 0.5) * 26;
          ctx.fillStyle = m.colorHex;
          ctx.beginPath();
          ctx.arc(gx, gy, 9, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = m.accentHex;
          ctx.beginPath();
          ctx.arc(gx, gy, 4.5, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        // Columnar Deccan Trap Basalt vertical cooling joints
        ctx.strokeStyle = 'rgba(15, 17, 22, 0.42)';
        ctx.lineWidth = 2;
        for (let x = 22; x < w; x += 36) {
          ctx.beginPath();
          ctx.moveTo(x, cy - bandPx * 0.9);
          ctx.lineTo(x + (seeded01(x) - 0.5) * 4, cy + bandPx * 1.1);
          ctx.stroke();
        }
      }
    });
  }

  // 5. Deep Bedrock Grain Texture (Granite speckles for crystalline or dark basalt joints)
  const bedTopPx = worldYToPx(mesh.baseThickness * 0.22);
  if (composition.bedrockLabel.toLowerCase().includes('crystalline')) {
    for (let i = 0; i < 240; i++) {
      const gx = seeded01(i * 19.3) * w;
      const gy = bedTopPx + seeded01(i * 6.7) * (h - bedTopPx);
      ctx.fillStyle = i % 2 === 0 ? 'rgba(244, 219, 216, 0.22)' : 'rgba(24, 22, 26, 0.35)';
      ctx.fillRect(gx, gy, 4, 3);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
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

  // Flowing aquatic contour ripples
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

  // Subtle subsurface hydraulic flow chevrons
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

/** Builds a sculpted 3D groundwater volume (undulating top water table + front side water sheets + meniscus rim). */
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
  const xMin = mode === 'cutaway' ? cutX + 0.02 : -half + 0.04;
  const xMax = half - 0.02;
  const zMin = mode === 'cutaway' ? cutZ + 0.02 : -half + 0.04;
  const zMax = half - 0.02;

  const segs = mode === 'cutaway' ? 14 : isSoftwareGl ? 14 : 22;
  const aqBotY = Math.max(0.24, mesh.baseThickness * composition.aquifer.bottomPlinthFrac);

  // 1. Undulating Water Table Top Surface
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
  // Crystal-clear aquamarine translucency so underlying aquifer conduits and mineral beds remain sharply legible!
  const waterOpacity = mode === 'cutaway' ? 0.46 : mode === 'exploded' ? 0.62 : 0.40;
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

  // 2. Translucent Water Body Vertical Front Curtains (volumetric water-lens depth without hiding rock below)
  const curtainPos: number[] = [];
  const pushCurtainEdge = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => {
    const bot = Math.min(aqBotY, y0 - 0.18, y1 - 0.18);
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
    opacity: mode === 'cutaway' ? 0.30 : 0.24,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const curtainMesh = new THREE.Mesh(curtainGeo, curtainMat);
  curtainMesh.renderOrder = 3;
  group.add(curtainMesh);

  // 3. Glowing Cyan Meniscus Rim Line along outer water perimeter + interior cutaway rock contact!
  const rimPts: THREE.Vector3[] = [];
  for (let c = 0; c <= segs; c++) {
    const i = (segs * (segs + 1) + c) * 3;
    rimPts.push(new THREE.Vector3(topVerts[i], topVerts[i + 1] + 0.015, topVerts[i + 2]));
  }
  for (let r = segs - 1; r >= 0; r--) {
    const i = (r * (segs + 1) + segs) * 3;
    rimPts.push(new THREE.Vector3(topVerts[i], topVerts[i + 1] + 0.015, topVerts[i + 2]));
  }
  const rimGeo = new THREE.BufferGeometry().setFromPoints(rimPts);
  const rimLine = new THREE.Line(
    rimGeo,
    new THREE.LineBasicMaterial({ color: 0xe0f2fe, transparent: true, opacity: 0.96 })
  );
  rimLine.renderOrder = 5;
  group.add(rimLine);

  if (mode === 'cutaway') {
    const wallContactPts: THREE.Vector3[] = [];
    for (let r = segs; r >= 0; r--) {
      const i = r * (segs + 1) * 3;
      wallContactPts.push(new THREE.Vector3(topVerts[i] + 0.015, topVerts[i + 1] + 0.016, topVerts[i + 2]));
    }
    for (let c = 1; c <= segs; c++) {
      const i = c * 3;
      wallContactPts.push(new THREE.Vector3(topVerts[i], topVerts[i + 1] + 0.016, topVerts[i + 2] + 0.015));
    }
    const wallContactLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(wallContactPts),
      new THREE.LineBasicMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.96 })
    );
    wallContactLine.renderOrder = 5;
    group.add(wallContactLine);
  }

  return group;
}

/**
 * Builds composite 3D Aquifer Formation geometry:
 * - Porous/fractured aquifer stratum body
 * - Archetype-specific hydrogeological conduits (fracture tubes, gravel/laterite pores, sandstone channels)
 * - Architectural monitoring piezometer well tube descending from the terrain into the water table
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
  const xMin = mode === 'cutaway' ? cutX + 0.06 : -half + 0.25;
  const xMax = half - 0.08;
  const zMin = mode === 'cutaway' ? cutZ + 0.06 : -half + 0.25;
  const zMax = half - 0.08;
  const spanX = Math.max(0.5, xMax - xMin);
  const spanZ = Math.max(0.5, zMax - zMin);
  const cx = (xMin + xMax) * 0.5;
  const cz = (zMin + zMax) * 0.5;

  const topY = mesh.baseThickness * composition.aquifer.topPlinthFrac - 0.04;
  const botY = Math.max(0.22, mesh.baseThickness * composition.aquifer.bottomPlinthFrac);
  const midY = (topY + botY) * 0.5;
  const thick = Math.max(0.18, topY - botY);

  const conduitColor = new THREE.Color(composition.aquifer.conduitColorHex);
  const aquiferColor = new THREE.Color(composition.aquifer.colorHex);

  // 1. Saturated Porous Aquifer Matrix Block (slightly recessed inside water curtain)
  const slabMesh = new THREE.Mesh(
    new THREE.BoxGeometry(spanX - 0.06, thick * 0.85, spanZ - 0.06),
    new THREE.MeshStandardMaterial({
      color: aquiferColor,
      roughness: 0.72,
      metalness: 0.06,
      transparent: true,
      opacity: mode === 'cutaway' ? 0.34 : 0.28,
      depthWrite: false,
    })
  );
  slabMesh.position.set(cx, midY, cz);
  slabMesh.renderOrder = 2;
  group.add(slabMesh);

  // 2. Archetype-Specific 3D Hydrogeological Structures
  const arch = composition.aquifer.archetype;
  if (arch === 'fractured_basalt' || arch === 'crystalline') {
    // Glowing 3D groundwater fracture-vein conduits using TubeGeometry
    const conduitMat = new THREE.MeshStandardMaterial({
      color: conduitColor,
      emissive: aquiferColor,
      emissiveIntensity: 0.45,
      roughness: 0.24,
      metalness: 0.15,
    });
    const veinCount = mode === 'cutaway' ? 5 : 9;
    for (let i = 0; i < veinCount; i++) {
      const t = (i + 0.5) / veinCount;
      const p0 = new THREE.Vector3(
        xMin + 0.15,
        midY + (seeded01(i * 3.7) - 0.5) * thick * 0.55,
        zMin + t * (spanZ - 0.3) + 0.15
      );
      const p1 = new THREE.Vector3(
        cx + (seeded01(i * 7.1) - 0.5) * spanX * 0.35,
        midY + (seeded01(i * 11.3) - 0.5) * thick * 0.45,
        cz + (seeded01(i * 5.9) - 0.5) * spanZ * 0.45
      );
      const p2 = new THREE.Vector3(
        xMax - 0.12,
        midY + (seeded01(i * 13.1) - 0.5) * thick * 0.55,
        zMin + ((1 - t * 0.65) * (spanZ - 0.3)) + 0.15
      );
      const curve = new THREE.CatmullRomCurve3([p0, p1, p2]);
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 16, 0.042, 7, false), conduitMat);
      group.add(tube);
    }
  } else if (arch === 'alluvial' || arch === 'laterite') {
    // InstancedMesh of permeable gravel/pebble/vesicle water pockets
    const count = mode === 'cutaway' ? 38 : 68;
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
      dummy.position.set(
        xMin + 0.2 + seeded01(i * 4.1) * (spanX - 0.4),
        botY + 0.06 + seeded01(i * 9.7) * Math.max(0.08, thick - 0.12),
        zMin + 0.2 + seeded01(i * 6.3) * (spanZ - 0.4)
      );
      dummy.rotation.set(seeded01(i) * Math.PI, seeded01(i * 2) * Math.PI, 0);
      const sx = 0.85 + seeded01(i * 13.3) * 0.9;
      const sy = 0.45 + seeded01(i * 5.1) * 0.35;
      dummy.scale.set(sx, sy, sx * 0.9);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
      colorTmp.setHex(i % 3 === 0 ? 0x38bdf8 : i % 2 === 0 ? 0x0ea5e9 : arch === 'laterite' ? 0xb45309 : 0xc2b28f);
      inst.setColorAt(i, colorTmp);
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.computeBoundingSphere();
    group.add(inst);
  } else {
    // Gondwana Sandstone / Limestone confined porous aquifer channels (layered translucent bars + karst tubes)
    const layerCount = 3;
    for (let l = 0; l < layerCount; l++) {
      const ly = botY + ((l + 0.5) / layerCount) * thick;
      const band = new THREE.Mesh(
        new THREE.BoxGeometry(spanX - 0.18, thick * 0.18, spanZ - 0.18),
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

  // 3. Architectural Hydrogeological Monitoring Piezometer Column (Cutaway & X-Ray modes only)
  if (mode === 'cutaway' || mode === 'xray') {
    const wellX = mode === 'cutaway' ? cutX + spanX * 0.24 : 2.1;
    const wellZ = mode === 'cutaway' ? cutZ + spanZ * 0.24 : 2.1;
    const surfY = mesh.groundHeightAt(wellX, wellZ);
    const wtY = evaluateWaterTableY(wellX, wellZ, mesh, composition);
    const wellH = Math.max(0.5, surfY - botY + 0.16);

    const wellGroup = new THREE.Group();
    const pipe = new THREE.Mesh(
      new THREE.CylinderGeometry(0.052, 0.052, wellH, 10),
      new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.34, metalness: 0.72 })
    );
    pipe.position.set(wellX, botY + wellH * 0.5, wellZ);
    wellGroup.add(pipe);

    // Subtle brushed-brass depth gauge rings along the piezometer column
    const ringMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.3, metalness: 0.8 });
    for (const frac of [0.35, 0.72]) {
      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.068, 0.04, 10), ringMat);
      band.position.set(wellX, botY + wellH * frac, wellZ);
      wellGroup.add(band);
    }

    // Glowing cyan water-level collar right at the exact water table intersection
    const wtRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.17, 0.032, 8, 20),
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0284c7,
        emissiveIntensity: 0.65,
        roughness: 0.2,
        metalness: 0.2,
      })
    );
    wtRing.rotation.x = Math.PI / 2;
    wtRing.position.set(wellX, wtY + 0.02, wellZ);
    wellGroup.add(wtRing);

    // Wellhead cap just above surface
    const cap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.09, 0.11, 10),
      new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.28, metalness: 0.35 })
    );
    cap.position.set(wellX, surfY + 0.12, wellZ);
    wellGroup.add(cap);

    group.add(wellGroup);
  }

  return group;
}

/**
 * Builds composite 3D procedural Mineral Deposits & Ore Formations embedded at their real geological depth:
 * - Coal / Limestone seams -> sculpted multi-layered bedded ledges
 * - Bauxite / Silica lenses -> nodular undulating plateau pods
 * - Iron Ore / Chromite lodes -> faceted metallic crystalline ore bodies
 * - Manganese / Kyanite / Copper veins -> dipping 3D TubeGeometry veins studded with crystals
 * - Zeolite / Fluorite geodes -> cavity rim rings + sparkling crystal clusters
 * - Deccan Basalt host -> architectural hexagonal columnar basalt pillars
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
    const rawCenterY =
      mode === 'exploded'
        ? 0.24 + mIdx * 0.16
        : Math.max(0.28, Math.min(mesh.baseThickness - 0.18, mesh.baseThickness * (1 - spec.depthFrac)));
    const thick = Math.max(0.18, mesh.baseThickness * spec.thicknessFrac);

    // In Cutaway mode, shallow above-water formations (Laterite Cap / Bauxite) embed flush into the two interior
    // cut rock faces instead of floating detached over the open water pool!
    const embedInCutawayWall = mode === 'cutaway' && rawCenterY > waterTableBaseY - 0.04;

    const primaryMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(spec.colorHex),
      emissive: spec.emissiveHex ? new THREE.Color(spec.emissiveHex) : new THREE.Color(0x000000),
      emissiveIntensity: spec.emissiveHex ? 0.38 : 0,
      roughness: spec.roughness,
      metalness: spec.metalness,
    });

    const accentMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(spec.accentHex),
      emissive: spec.emissiveHex ? new THREE.Color(spec.emissiveHex) : new THREE.Color(0x000000),
      emissiveIntensity: spec.emissiveHex ? 0.24 : 0,
      roughness: Math.max(0.14, spec.roughness - 0.22),
      metalness: Math.min(0.92, spec.metalness + 0.25),
    });

    const formationGroup = new THREE.Group();

    if (spec.geometryKind === 'seam') {
      // Terraced stepped geological seams (Coal Seam / Limestone): step each seam cleanly so multiple seams never hide each other!
      const step = seamStepIdx++;
      const benchScaleX = mode === 'cutaway' ? (step === 0 ? 0.94 : 0.56) : 0.94;
      const benchScaleZ = mode === 'cutaway' ? (step === 0 ? 0.94 : 0.56) : 0.94;
      const benchW = spanX * benchScaleX;
      const benchD = spanZ * benchScaleZ;
      const benchCX = mode === 'cutaway' ? xMin + benchW * 0.5 : cx;
      const benchCZ = mode === 'cutaway' ? zMin + benchD * 0.5 : cz;
      const seamY = mode === 'cutaway' ? (step === 0 ? 0.44 : 0.82) : rawCenterY;
      const seamH = Math.max(0.24, thick * 1.15);

      const mainSlab = new THREE.Mesh(new THREE.BoxGeometry(benchW, seamH, benchD), primaryMat);
      mainSlab.position.set(benchCX, seamY, benchCZ);
      formationGroup.add(mainSlab);

      // Crisp specular parting cap + bright bedding trim so Coal & Limestone read unmistakably under water
      const rimStrip = new THREE.Mesh(
        new THREE.BoxGeometry(benchW + 0.04, seamH * 0.22, benchD + 0.04),
        accentMat
      );
      rimStrip.position.set(benchCX, seamY + seamH * 0.52, benchCZ);
      formationGroup.add(rimStrip);

      // Fractured blocky coal / limestone outcrops stepping along the exposed SE terrace rim
      const chunkCount = mode === 'cutaway' ? 6 : 10;
      for (let i = 0; i < chunkCount; i++) {
        const w = 0.34 + seeded01(mIdx * 13 + i) * 0.42;
        const d = 0.30 + seeded01(mIdx * 19 + i) * 0.38;
        const h = seamH * (0.85 + seeded01(i * 5) * 0.55);
        const block = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), i % 2 === 0 ? accentMat : primaryMat);
        block.position.set(
          xMin + 0.22 + seeded01(i * 7.3 + mIdx) * Math.max(0.3, benchW - 0.32),
          seamY + h * 0.22,
          zMin + 0.22 + seeded01(i * 11.9 + mIdx) * Math.max(0.3, benchD - 0.32)
        );
        block.rotation.y = (seeded01(i * 2.3) - 0.5) * 0.35;
        formationGroup.add(block);
      }
    } else if (spec.geometryKind === 'lens') {
      if (embedInCutawayWall) {
        // Embed plateau Laterite / Bauxite lenses cleanly along the two interior cutaway rock walls (never floating!)
        const wallLedges = 4;
        for (let i = 0; i < wallLedges; i++) {
          const t = (i + 0.5) / wallLedges;
          // Along Z-cut interior face (z = cutZ)
          const podZ = new THREE.Mesh(new THREE.DodecahedronGeometry(0.46 + seeded01(i * 3.1) * 0.16, 1), primaryMat);
          podZ.scale.set(1.55, 0.36, 0.55);
          podZ.position.set(xMin + t * (spanX - 0.5) + 0.25, rawCenterY + (seeded01(i * 4.3) - 0.5) * 0.12, cutZ + 0.08);
          formationGroup.add(podZ);

          // Along X-cut interior face (x = cutX)
          const podX = new THREE.Mesh(new THREE.DodecahedronGeometry(0.46 + seeded01(i * 6.7) * 0.16, 1), primaryMat);
          podX.scale.set(0.55, 0.36, 1.55);
          podX.position.set(cutX + 0.08, rawCenterY + (seeded01(i * 5.9) - 0.5) * 0.12, zMin + t * (spanZ - 0.5) + 0.25);
          formationGroup.add(podX);
        }
        // Highlighted pisolitic nodules studded along both interior rock ledges
        const nodCount = 12;
        const nodules = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(0.11, 0), accentMat, nodCount);
        const dummy = new THREE.Object3D();
        for (let i = 0; i < nodCount; i++) {
          const onZ = i % 2 === 0;
          const t = ((Math.floor(i / 2) + 0.4) / (nodCount / 2));
          dummy.position.set(
            onZ ? xMin + 0.2 + t * (spanX - 0.4) : cutX + 0.16,
            rawCenterY + (seeded01(i * 2.7) - 0.5) * 0.18,
            onZ ? cutZ + 0.16 : zMin + 0.2 + t * (spanZ - 0.4)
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
        // Full-footprint nodular plateau pods (X-Ray / Exploded / deeper Silica lenses)
        const podCount = mode === 'cutaway' ? 4 : 6;
        for (let i = 0; i < podCount; i++) {
          const pod = new THREE.Mesh(new THREE.DodecahedronGeometry(0.58 + seeded01(i * 3.7) * 0.26, 1), primaryMat);
          pod.scale.set(1.4, 0.34, 1.2);
          pod.position.set(
            xMin + 0.45 + seeded01(i * 8.1 + mIdx) * Math.max(0.4, spanX - 0.9),
            rawCenterY + (seeded01(i * 4.3) - 0.5) * 0.12,
            zMin + 0.45 + seeded01(i * 12.7 + mIdx) * Math.max(0.4, spanZ - 0.9)
          );
          formationGroup.add(pod);
        }
      }
    } else if (spec.geometryKind === 'lode') {
      // Bold Grounded Metallic Crystalline Ore Lodes (Hematite Iron Ore / Chromite) rising from bedrock floor
      const clusterCount = mode === 'cutaway' ? 7 : 10;
      for (let i = 0; i < clusterCount; i++) {
        // Spread prominently toward the outer SE foreground in cutaway mode so iron ore never gets buried behind benches
        const bx =
          mode === 'cutaway'
            ? xMin + spanX * (0.28 + seeded01(i * 5.3 + mIdx * 11) * 0.66)
            : xMin + 0.4 + seeded01(i * 5.3 + mIdx * 11) * Math.max(0.5, spanX - 0.8);
        const bz =
          mode === 'cutaway'
            ? zMin + spanZ * (0.28 + seeded01(i * 9.7 + mIdx * 7) * 0.66)
            : zMin + 0.4 + seeded01(i * 9.7 + mIdx * 7) * Math.max(0.5, spanZ - 0.8);
        const by = mode === 'cutaway' ? 0.56 + seeded01(i * 3.9) * 0.42 : rawCenterY + (seeded01(i * 3.9) - 0.5) * 0.24;

        const core = new THREE.Mesh(new THREE.DodecahedronGeometry(0.40 + seeded01(i * 4.1) * 0.22, 0), primaryMat);
        core.scale.set(1.25, 0.92, 1.15);
        core.position.set(bx, by, bz);
        core.rotation.set(seeded01(i) * 1.2, seeded01(i * 2) * 2.1, 0.3);
        formationGroup.add(core);

        for (let k = 0; k < 2; k++) {
          const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.20 + k * 0.05, 0), accentMat);
          crystal.position.set(
            bx + (k === 0 ? 0.24 : -0.20),
            by + 0.24 + k * 0.08,
            bz + (k === 0 ? 0.18 : -0.16)
          );
          crystal.rotation.set(0.4 + k, 0.9 * i, 0.3);
          formationGroup.add(crystal);
        }
      }
    } else if (spec.geometryKind === 'vein') {
      // Dipping branching 3D metallic mineral veins (Manganese / Kyanite / Copper-Gold)
      const veinCount = mode === 'cutaway' ? 4 : 6;
      for (let i = 0; i < veinCount; i++) {
        const t = (i + 0.5) / veinCount;
        const start = new THREE.Vector3(xMin + 0.12, Math.max(0.24, rawCenterY - 0.24), zMin + t * (spanZ - 0.4) + 0.2);
        const mid = new THREE.Vector3(
          cx + (seeded01(i * 7.7 + mIdx) - 0.5) * spanX * 0.35,
          rawCenterY + 0.14,
          cz + (seeded01(i * 4.9 + mIdx) - 0.5) * spanZ * 0.35
        );
        const end = new THREE.Vector3(
          xMax - 0.14,
          Math.min(waterTableBaseY - 0.08, rawCenterY + 0.32),
          zMin + (1 - t * 0.5) * (spanZ - 0.4) + 0.2
        );
        const curve = new THREE.CatmullRomCurve3([start, mid, end]);
        const veinMesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 14, 0.105, 7, false), primaryMat);
        formationGroup.add(veinMesh);

        for (const frac of [0.28, 0.58, 0.84]) {
          const pt = curve.getPoint(frac);
          const node = new THREE.Mesh(new THREE.OctahedronGeometry(0.17, 0), accentMat);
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
        const gy = Math.min(waterTableBaseY - 0.1, rawCenterY) + (seeded01(i * 3.3) - 0.5) * 0.22;

        const rim = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.07, 8, 14), primaryMat);
        rim.position.set(gx, gy, gz);
        rim.rotation.set(Math.PI * 0.35, i * 0.8, 0.2);
        formationGroup.add(rim);

        const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.16, 0), accentMat);
        crystal.position.set(gx, gy, gz);
        crystal.rotation.set(0.6, i * 1.1, 0.4);
        formationGroup.add(crystal);
      }
    } else {
      // Architectural Hexagonal Columnar Deccan Trap Basalt pillars (honest host rock for non-mining districts)
      const colGeo = new THREE.CylinderGeometry(0.28, 0.30, 1.0, 6);
      const count = mode === 'cutaway' ? 22 : 26;
      const inst = new THREE.InstancedMesh(colGeo, primaryMat, count);
      const dummy = new THREE.Object3D();
      const tint = new THREE.Color();
      for (let i = 0; i < count; i++) {
        const colH = 0.55 + seeded01(i * 5.7) * 0.58;
        const bx = xMin + 0.32 + seeded01(i * 7.3) * Math.max(0.4, spanX - 0.64);
        const bz = zMin + 0.32 + seeded01(i * 11.1) * Math.max(0.4, spanZ - 0.64);
        dummy.position.set(bx, 0.14 + colH * 0.5, bz);
        dummy.rotation.set(0, (i % 6) * (Math.PI / 6), 0);
        dummy.scale.set(0.88 + seeded01(i * 3.1) * 0.34, colH, 0.88 + seeded01(i * 3.1) * 0.34);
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
  const strataTex = buildDynamicStrataTexture(solidMesh, composition, visibility, maxAnisotropy);
  const cutaway = buildCutawayTerrainGeometry(solidMesh, 0.52);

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
    // 1. Cutaway Top Sculpted Surface (75% opaque terrain + hairline ghost wireframe over the removed SE corner)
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

    // 2. Cutaway Outer + Exposed Interior Cross-Section Geological Walls
    const wallMat = new THREE.MeshStandardMaterial({
      map: strataTex,
      roughness: 0.86,
      metalness: 0.06,
    });

    const outerWallGeo = new THREE.BufferGeometry();
    outerWallGeo.setAttribute('position', new THREE.BufferAttribute(cutaway.cutOuterWallPositions, 3));
    outerWallGeo.setAttribute('normal', new THREE.BufferAttribute(cutaway.cutOuterWallNormals, 3));
    outerWallGeo.setAttribute('uv', new THREE.BufferAttribute(cutaway.cutOuterWallUvs, 2));
    const outerWallMesh = new THREE.Mesh(outerWallGeo, wallMat);
    outerWallMesh.castShadow = !isSoftwareGl;
    outerWallMesh.receiveShadow = !isSoftwareGl;
    root.add(outerWallMesh);

    const innerWallGeo = new THREE.BufferGeometry();
    innerWallGeo.setAttribute('position', new THREE.BufferAttribute(cutaway.cutInnerWallPositions, 3));
    innerWallGeo.setAttribute('normal', new THREE.BufferAttribute(cutaway.cutInnerWallNormals, 3));
    innerWallGeo.setAttribute('uv', new THREE.BufferAttribute(cutaway.cutInnerWallUvs, 2));
    const innerWallMesh = new THREE.Mesh(innerWallGeo, wallMat.clone());
    innerWallMesh.receiveShadow = !isSoftwareGl;
    root.add(innerWallMesh);

    // 3. Exposed Stepped Bedrock Floor inside the SE Cutaway Cavity (anchored flush at y = 0..0.20)
    const cavityW = half - cutaway.cutWorldX;
    const cavityD = half - cutaway.cutWorldZ;
    const bedrockFloor = new THREE.Mesh(
      new THREE.BoxGeometry(cavityW, 0.2, cavityD),
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(composition.bedrockColorHex),
        roughness: 0.9,
        metalness: 0.08,
      })
    );
    bedrockFloor.position.set(cutaway.cutWorldX + cavityW * 0.5, 0.1, cutaway.cutWorldZ + cavityD * 0.5);
    bedrockFloor.receiveShadow = !isSoftwareGl;
    root.add(bedrockFloor);

    // Subtle architectural hairline ghost outline of the removed SE corner footprint
    const ghostTopEdges: THREE.Vector3[] = [
      new THREE.Vector3(cutaway.cutWorldX, solidMesh.groundHeightAt(cutaway.cutWorldX, half), half),
      new THREE.Vector3(half, solidMesh.groundHeightAt(half, half), half),
      new THREE.Vector3(half, solidMesh.groundHeightAt(half, cutaway.cutWorldZ), cutaway.cutWorldZ),
    ];
    const ghostLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(ghostTopEdges),
      new THREE.LineBasicMaterial({ color: 0x475569, transparent: true, opacity: 0.42 })
    );
    root.add(ghostLine);

    // Vertical corner wireframe guide post at SE corner (+half, +half)
    const seTopY = solidMesh.groundHeightAt(half, half);
    const cornerPost = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(half, 0.2, half),
        new THREE.Vector3(half, seTopY, half),
      ]),
      new THREE.LineBasicMaterial({ color: 0x475569, transparent: true, opacity: 0.38 })
    );
    root.add(cornerPost);

    // 4. Watertight bottom cap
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

    // 5. Exposed 3D Subsurface Formations inside the open SE Cutaway!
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
        map: strataTex,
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

    if (visibility.groundwater && composition.hasGroundwater) {
      const wtY = solidMesh.baseThickness * composition.groundwater.waterTablePlinthFrac;
      const ringGeo = new THREE.BoxGeometry(solidMesh.worldSize + 0.04, 0.045, solidMesh.worldSize + 0.04);
      const ringMat = new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0284c7,
        emissiveIntensity: 0.45,
        roughness: 0.25,
        metalness: 0.15,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.position.y = wtY;
      root.add(ring);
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
    strataTex.dispose();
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

    const boxEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(solidMesh.worldSize, solidMesh.baseThickness, solidMesh.worldSize)),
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
    strataTex.dispose();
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

    // 2. Mineral Horizon Plate (seated cleanly at y = 0.90 .. 1.50)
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

    // 3. Groundwater & Aquifer Hydro-Plate (floating cleanly at y = 1.95 .. 2.75)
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

    // 4. Sculpted Surface Topography Shell (floating cleanly above hydro-plate: baseThickness 2.15 + 1.30 = 3.45)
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
