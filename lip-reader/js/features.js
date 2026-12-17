// Medidas de la boca que se comparan entre una frase y los ejemplos guardados.
//
// Cada fotograma se resume en N_FEAT números: anchos, alturas y áreas de los
// labios, la posición de la mandíbula y los coeficientes de expresión de la boca.
// Todo está en unidades de "distancia entre los ojos", así que no depende de lo
// cerca que esté la cara de la cámara.

import { IX, BS, OUTER, INNER } from './geometry.js';

export const FEATURES = [
  // [nombre, cambio típico al hablar]
  ['outerWidth', 0.04], ['innerWidth', 0.04], ['innerHeight', 0.05], ['innerHeightSides', 0.05],
  ['outerHeight', 0.05], ['upperLip', 0.02], ['lowerLip', 0.02], ['innerArea', 0.012],
  ['outerArea', 0.015], ['upperY', 0.03], ['lowerY', 0.05], ['chinY', 0.05],
  ['cornerY', 0.02], ['protrusion', 0.03],
  ['jawOpen', 0.1], ['mouthClose', 0.08], ['mouthFunnel', 0.1], ['mouthPucker', 0.15],
  ['smile', 0.1], ['stretch', 0.08], ['rollLower', 0.1], ['rollUpper', 0.08],
  ['shrugLower', 0.1], ['shrugUpper', 0.1], ['press', 0.08], ['lowerDown', 0.1],
  ['upperUp', 0.08], ['cheekPuff', 0.05], ['jawForward', 0.05],
];
export const N_FEAT = FEATURES.length;
export const F = Object.fromEntries(FEATURES.map(([name], i) => [name, i]));
export const TYPICAL = Float32Array.from(FEATURES, ([, typical]) => typical);

// Muestras por segundo a las que se lleva cada frase antes de compararla.
export const RATE = 25;

const OUTER_START = 0;
const INNER_START = OUTER.length;

function dist(f, a, b) {
  return Math.hypot(f[a * 3] - f[b * 3], f[a * 3 + 1] - f[b * 3 + 1]);
}

function area(f, start, count) {
  let s = 0;
  for (let k = 0; k < count; k += 1) {
    const i = (start + k) * 3;
    const j = (start + ((k + 1) % count)) * 3;
    s += f[i] * f[j + 1] - f[j] * f[i + 1];
  }
  return Math.abs(s) / 2;
}

/** Calcula las medidas de un fotograma (Float32Array de FRAME_SIZE). */
export function featuresOf(frame, out = new Float32Array(N_FEAT)) {
  const f = frame;
  const y = (k) => f[k * 3 + 1];
  const z = (k) => f[k * 3 + 2];
  out[0] = dist(f, IX.cornerR, IX.cornerL);
  out[1] = dist(f, IX.innerR, IX.innerL);
  out[2] = dist(f, IX.upperIn, IX.lowerIn);
  out[3] = (dist(f, IX.upperInR, IX.lowerInR) + dist(f, IX.upperInL, IX.lowerInL)) / 2;
  out[4] = dist(f, IX.upperOut, IX.lowerOut);
  out[5] = dist(f, IX.upperOut, IX.upperIn);
  out[6] = dist(f, IX.lowerIn, IX.lowerOut);
  out[7] = area(f, INNER_START, INNER.length);
  out[8] = area(f, OUTER_START, OUTER.length);
  out[9] = y(IX.upperOut);
  out[10] = y(IX.lowerOut);
  out[11] = y(IX.chin);
  out[12] = (y(IX.cornerR) + y(IX.cornerL)) / 2;
  out[13] = (z(IX.upperOut) + z(IX.lowerOut) + z(IX.upperIn) + z(IX.lowerIn)) / 4 - (z(IX.cornerR) + z(IX.cornerL)) / 2;
  out[14] = f[BS.jawOpen];
  out[15] = f[BS.mouthClose];
  out[16] = f[BS.mouthFunnel];
  out[17] = f[BS.mouthPucker];
  out[18] = (f[BS.mouthSmileLeft] + f[BS.mouthSmileRight]) / 2;
  out[19] = (f[BS.mouthStretchLeft] + f[BS.mouthStretchRight]) / 2;
  out[20] = f[BS.mouthRollLower];
  out[21] = f[BS.mouthRollUpper];
  out[22] = f[BS.mouthShrugLower];
  out[23] = f[BS.mouthShrugUpper];
  out[24] = (f[BS.mouthPressLeft] + f[BS.mouthPressRight]) / 2;
  out[25] = (f[BS.mouthLowerDownLeft] + f[BS.mouthLowerDownRight]) / 2;
  out[26] = (f[BS.mouthUpperUpLeft] + f[BS.mouthUpperUpRight]) / 2;
  out[27] = f[BS.cheekPuff];
  out[28] = f[BS.jawForward];
  return out;
}

/**
 * Convierte los fotogramas de un tramo [t0, t1] (en ms) en una secuencia de
 * medidas a RATE muestras por segundo, relativa a la boca en reposo.
 *
 * @param {{t:number, data:Float32Array|null}[]} samples  ordenados por tiempo; data es null si no había cara.
 * @param {Float32Array|null} rest  fotograma de la boca en reposo (o null).
 * @returns {{n:number, data:Float32Array, maxGap:number}|null}
 *   maxGap: el hueco más largo sin cara dentro del tramo, en ms.
 */
export function buildSequence(samples, rest, t0, t1) {
  const pts = [];
  for (const s of samples) {
    if (s.data && s.t >= t0 - 250 && s.t <= t1 + 250) pts.push({ t: s.t, f: featuresOf(s.data) });
  }
  if (pts.length < 2 || t1 <= t0) return null;

  let maxGap = Math.max(0, pts[0].t - t0, t1 - pts[pts.length - 1].t);
  for (let i = 1; i < pts.length; i += 1) {
    if (pts[i].t > t0 && pts[i - 1].t < t1) maxGap = Math.max(maxGap, Math.min(pts[i].t, t1) - Math.max(pts[i - 1].t, t0));
  }

  const restF = rest ? featuresOf(rest) : null;
  const n = Math.max(2, Math.round(((t1 - t0) / 1000) * RATE) + 1);
  const raw = new Float32Array(n * N_FEAT);
  let j = 0;
  for (let i = 0; i < n; i += 1) {
    const t = t0 + (i * 1000) / RATE;
    while (j < pts.length - 2 && pts[j + 1].t <= t) j += 1;
    const a = pts[j];
    const b = pts[j + 1];
    const w = Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t || 1)));
    for (let d = 0; d < N_FEAT; d += 1) {
      raw[i * N_FEAT + d] = a.f[d] + (b.f[d] - a.f[d]) * w - (restF ? restF[d] : 0);
    }
  }

  // Suavizado ligero (1-2-1) para quitar el temblor de los puntos.
  const data = new Float32Array(raw);
  for (let i = 1; i < n - 1; i += 1) {
    for (let d = 0; d < N_FEAT; d += 1) {
      data[i * N_FEAT + d] = (raw[(i - 1) * N_FEAT + d] + 2 * raw[i * N_FEAT + d] + raw[(i + 1) * N_FEAT + d]) / 4;
    }
  }
  return { n, data, maxGap };
}

// Medidas que se usan para saber si la boca se está moviendo, con la escala del
// cambio que se considera "un movimiento".
export const ACTIVITY = [
  'innerHeight', 'innerArea', 'outerWidth', 'lowerY', 'chinY', 'upperY', 'protrusion',
  'jawOpen', 'mouthClose', 'mouthFunnel', 'mouthPucker', 'smile', 'press', 'lowerDown',
  'upperUp', 'rollLower', 'rollUpper',
].map((name) => ({ i: F[name], s: TYPICAL[F[name]] }));
