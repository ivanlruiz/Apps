// Caras sintéticas para las pruebas: genera los 478 puntos de MediaPipe (solo
// los que usa la app) con la boca más o menos abierta, ancha o redondeada.

import { frameFromLandmarks } from '../js/geometry.js';

const OUTER = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146];
const INNER = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95];

/** Generador pseudoaleatorio con semilla, para que las pruebas sean repetibles. */
export function rng(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/**
 * Puntos de una cara de frente, en "distancias entre ojos".
 * open: 0 cerrada .. 1 muy abierta; width: 1 normal; pucker: 0..1 labios en "u".
 */
export function syntheticFace({ open = 0, width = 1, pucker = 0 } = {}) {
  const p = new Map();
  p.set(33, [-0.5, -0.45, 0.05]);
  p.set(263, [0.5, -0.45, 0.05]);
  p.set(133, [-0.2, -0.45, 0.02]);
  p.set(362, [0.2, -0.45, 0.02]);
  p.set(1, [0, 0.1, -0.35]);
  p.set(2, [0, 0.25, -0.2]);
  p.set(98, [-0.15, 0.2, -0.1]);
  p.set(327, [0.15, 0.2, -0.1]);

  const cy = 0.55;
  const w = 0.32 * width * (1 - 0.3 * pucker);
  const wIn = 0.26 * width * (1 - 0.35 * pucker);
  const upIn = cy - 0.05 * open;
  const lowIn = cy + 0.004 + 0.2 * open;
  const upOut = upIn - 0.08;
  const lowOut = lowIn + 0.09;
  const lens = (ids, half, top, bottom, zFront) => {
    ids.forEach((id, k) => {
      const upper = k <= 10;
      const theta = upper ? Math.PI - (k * Math.PI) / 10 : ((k - 10) * Math.PI) / 10;
      const edge = upper ? top : bottom;
      const s = Math.sin(theta);
      p.set(id, [Math.cos(theta) * half, cy + (edge - cy) * s, -0.15 + zFront * s]);
    });
  };
  lens(OUTER, w, upOut, lowOut, -0.08 * pucker);
  lens(INNER, wIn, upIn, lowIn, -0.06 * pucker);
  p.set(152, [0, 1.0 + 0.25 * open, -0.05]);
  p.set(18, [0, 0.85 + 0.22 * open, -0.12]);
  p.set(200, [0, 0.92 + 0.24 * open, -0.08]);
  return p;
}

/**
 * Coloca la cara en una imagen: giro (grados), escala (px por unidad) y
 * posición; devuelve los puntos normalizados como los da MediaPipe.
 */
export function toLandmarks(face, { yaw = 0, roll = 0, pitch = 0, scale = 200, tx = 320, ty = 240, W = 640, H = 480, noise = 0, rand = Math.random } = {}) {
  const r = (deg) => (deg * Math.PI) / 180;
  const [cy, sy] = [Math.cos(r(yaw)), Math.sin(r(yaw))];
  const [cr, sr] = [Math.cos(r(roll)), Math.sin(r(roll))];
  const [cp, sp] = [Math.cos(r(pitch)), Math.sin(r(pitch))];
  const lm = Array.from({ length: 478 }, () => ({ x: tx / W, y: ty / H, z: 0 }));
  for (const [id, [x0, y0, z0]] of face) {
    // pitch (eje x), yaw (eje y), roll (eje z)
    let [x, y, z] = [x0, y0 * cp - z0 * sp, y0 * sp + z0 * cp];
    [x, z] = [x * cy + z * sy, -x * sy + z * cy];
    [x, y] = [x * cr - y * sr, x * sr + y * cr];
    const n = () => (rand() - 0.5) * 2 * noise;
    lm[id] = { x: (tx + (x + n()) * scale) / W, y: (ty + (y + n()) * scale) / H, z: ((z + n()) * scale) / W };
  }
  return lm;
}

/** Coeficientes de expresión aproximados para una boca sintética. */
export function blendshapesFor({ open = 0, width = 1, pucker = 0 } = {}) {
  return [
    { categoryName: 'jawOpen', score: 0.6 * open },
    { categoryName: 'mouthClose', score: open < 0.05 ? 0.2 : 0 },
    { categoryName: 'mouthPucker', score: pucker },
    { categoryName: 'mouthFunnel', score: 0.5 * pucker * open },
    { categoryName: 'mouthStretchLeft', score: Math.max(0, width - 1) },
    { categoryName: 'mouthStretchRight', score: Math.max(0, width - 1) },
    { categoryName: 'mouthLowerDownLeft', score: 0.4 * open },
    { categoryName: 'mouthLowerDownRight', score: 0.4 * open },
  ];
}

/** Fotograma de la app (Float32Array) para una boca sintética. */
export function makeFrame(params = {}, pose = {}) {
  const lm = toLandmarks(syntheticFace(params), pose);
  return frameFromLandmarks(lm, pose.W ?? 640, pose.H ?? 480, blendshapesFor(params)).data;
}
