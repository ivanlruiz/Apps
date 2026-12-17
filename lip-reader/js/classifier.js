// Reconoce frases comparándolas con los ejemplos que grabó el usuario.
//
// Usa DTW (alineamiento temporal dinámico): estira y encoge el tiempo para que
// dos versiones de la misma frase dichas a distinta velocidad se puedan comparar
// fotograma a fotograma. La frase reconocida es la del ejemplo más parecido.

import { N_FEAT, TYPICAL } from './features.js';

export const DIM = N_FEAT * 2; // medidas + su velocidad
const BAND = 0.35; // cuánto se puede desplazar el alineamiento (fracción de la duración)
const LENGTH_WEIGHT = 1.5; // penalización por duraciones muy distintas
const DELTA_WEIGHT = 0.8; // peso de la velocidad frente a la forma
const ACCEPT = 0.5; // seguridad mínima para dar una frase por reconocida

/** Escala de cada medida, calculada con todos los ejemplos (desviación típica). */
export function computeScales(seqs) {
  const sum = new Float64Array(DIM);
  const sumSq = new Float64Array(DIM);
  let count = 0;
  for (const seq of seqs) {
    const { n, data } = seq;
    for (let i = 0; i < n; i += 1) {
      const prev = Math.max(0, i - 1);
      const next = Math.min(n - 1, i + 1);
      for (let d = 0; d < N_FEAT; d += 1) {
        const v = data[i * N_FEAT + d];
        const dv = (data[next * N_FEAT + d] - data[prev * N_FEAT + d]) / ((next - prev) || 1);
        sum[d] += v;
        sumSq[d] += v * v;
        sum[N_FEAT + d] += dv;
        sumSq[N_FEAT + d] += dv * dv;
      }
      count += 1;
    }
  }
  const inv = new Float32Array(DIM);
  for (let d = 0; d < DIM; d += 1) {
    const typical = d < N_FEAT ? TYPICAL[d] : TYPICAL[d - N_FEAT] * 0.35;
    let std = typical;
    if (count >= 20) {
      const mean = sum[d] / count;
      std = Math.sqrt(Math.max(0, sumSq[d] / count - mean * mean));
      // Con pocos datos o medidas que casi no cambian, no exagerar el ruido.
      std = Math.max(std, typical * 0.3);
    }
    inv[d] = (d < N_FEAT ? 1 : DELTA_WEIGHT) / std;
  }
  return inv;
}

/** Normaliza una secuencia y le añade la velocidad de cada medida. */
export function prepare(seq, inv) {
  const { n, data } = seq;
  const out = new Float32Array(n * DIM);
  for (let i = 0; i < n; i += 1) {
    const prev = Math.max(0, i - 1);
    const next = Math.min(n - 1, i + 1);
    for (let d = 0; d < N_FEAT; d += 1) {
      out[i * DIM + d] = data[i * N_FEAT + d] * inv[d];
      const dv = (data[next * N_FEAT + d] - data[prev * N_FEAT + d]) / ((next - prev) || 1);
      out[i * DIM + N_FEAT + d] = dv * inv[N_FEAT + d];
    }
  }
  return out;
}

/**
 * Distancia DTW entre dos secuencias preparadas (paso simétrico, banda de
 * Sakoe-Chiba que sigue la diagonal), normalizada por la longitud del camino.
 */
export function dtw(a, n, b, m, dim = DIM) {
  const r = Math.max(2, Math.ceil(BAND * Math.max(n, m)));
  let prev = new Float64Array(m).fill(Infinity);
  let curr = new Float64Array(m).fill(Infinity);
  for (let i = 0; i < n; i += 1) {
    const c = n === 1 ? 0 : (i * (m - 1)) / (n - 1);
    const lo = Math.max(0, Math.floor(c - r));
    const hi = Math.min(m - 1, Math.ceil(c + r));
    curr.fill(Infinity);
    for (let j = lo; j <= hi; j += 1) {
      let s = 0;
      const ai = i * dim;
      const bj = j * dim;
      for (let k = 0; k < dim; k += 1) {
        const d = a[ai + k] - b[bj + k];
        s += d * d;
      }
      const cost = Math.sqrt(s);
      let best;
      if (i === 0 && j === 0) {
        best = 2 * cost;
      } else {
        best = Infinity;
        if (i > 0 && j > 0) best = prev[j - 1] + 2 * cost;
        if (i > 0 && prev[j] + cost < best) best = prev[j] + cost;
        if (j > 0 && curr[j - 1] + cost < best) best = curr[j - 1] + cost;
      }
      curr[j] = best;
    }
    [prev, curr] = [curr, prev];
  }
  return prev[m - 1] / (n + m) + LENGTH_WEIGHT * Math.abs(Math.log(n / m));
}

/**
 * Prepara el modelo a partir de los ejemplos guardados.
 * @param {{id:string, phraseId:string, seq:{n:number, data:Float32Array}}[]} examples
 */
export function buildModel(examples) {
  const inv = computeScales(examples.map((e) => e.seq));
  return {
    inv,
    items: examples.map((e) => ({ id: e.id, phraseId: e.phraseId, n: e.seq.n, data: prepare(e.seq, inv) })),
    threshold: null,
    temperature: null,
    stats: null,
  };
}

/**
 * Reconoce una secuencia.
 * @returns {{ranking: {phraseId:string, dist:number, p:number}[], accepted: boolean} | null}
 *   ranking: frases ordenadas de más a menos parecida; p es la seguridad (0 a 1).
 *   accepted: false si ni la más parecida se parece lo suficiente.
 */
export function classify(model, seq) {
  if (!model || !model.items.length || !seq) return null;
  const q = prepare(seq, model.inv);
  const best = new Map();
  for (const it of model.items) {
    const d = dtw(q, seq.n, it.data, it.n);
    if (!(best.get(it.phraseId) <= d)) best.set(it.phraseId, d);
  }
  const ranking = [...best].map(([phraseId, dist]) => ({ phraseId, dist, p: 0 })).sort((x, y) => x.dist - y.dist);
  // Probabilidad entre las frases conocidas: cuánto gana la más parecida a las demás.
  const temp = model.temperature || Math.max(1e-6, ranking[0].dist * 0.15);
  const weights = ranking.map((r) => Math.exp(-(r.dist - ranking[0].dist) / temp));
  const total = weights.reduce((s, w) => s + w, 0);
  // Y cuánto se parece de verdad: hasta el umbral cuenta entero; a partir de ahí
  // baja hasta 0 en 1,8 veces el umbral. Así una frase que no se enseñó, aunque
  // se parezca más a una que a otra, no sale con una seguridad alta.
  const t = model.threshold;
  const closeness = (d) => (t === null ? 1 : Math.min(1, Math.max(0, (1.8 * t - d) / (0.8 * t))));
  ranking.forEach((r, i) => { r.p = (weights[i] / total) * closeness(r.dist); });
  return { ranking, accepted: ranking[0].p >= ACCEPT };
}

function quantile(sorted, q) {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

const pause = () => new Promise((resolve) => { setTimeout(resolve, 0); });

/**
 * Estima la precisión con "dejar uno fuera": reconoce cada ejemplo con todos los
 * demás y cuenta los aciertos. También calibra el umbral de "no reconocido".
 * Actualiza model.threshold, model.temperature y model.stats.
 *
 * @param {(fraction:number) => void} [onProgress]
 * @param {{aborted:boolean}} [signal]  si signal.aborted pasa a true, se detiene y devuelve null.
 */
export async function evaluate(model, onProgress, signal) {
  // Siempre cede el turno al empezar, para que se pueda cancelar enseguida.
  await pause();
  if (signal?.aborted) return null;
  const { items } = model;
  const N = items.length;
  const D = new Float32Array(N * N);
  const total = (N * (N - 1)) / 2;
  let done = 0;
  let lastPause = Date.now();
  for (let i = 0; i < N; i += 1) {
    for (let j = i + 1; j < N; j += 1) {
      const d = dtw(items[i].data, items[i].n, items[j].data, items[j].n);
      D[i * N + j] = d;
      D[j * N + i] = d;
      done += 1;
      if (Date.now() - lastPause > 25) {
        onProgress?.(done / total);
        await pause();
        if (signal?.aborted) return null;
        lastPause = Date.now();
      }
    }
  }

  const counts = new Map();
  for (const it of items) counts.set(it.phraseId, (counts.get(it.phraseId) || 0) + 1);

  const intra = [];
  const perPhrase = new Map();
  const confusions = new Map();
  let correct = 0;
  let evaluated = 0;
  for (let i = 0; i < N; i += 1) {
    const own = items[i].phraseId;
    if (counts.get(own) < 2) continue;
    let nearest = -1;
    let nearestD = Infinity;
    let sameD = Infinity;
    for (let j = 0; j < N; j += 1) {
      if (j === i) continue;
      const d = D[i * N + j];
      if (d < nearestD) { nearestD = d; nearest = j; }
      if (items[j].phraseId === own && d < sameD) sameD = d;
    }
    const predicted = items[nearest].phraseId;
    const ok = predicted === own;
    evaluated += 1;
    if (ok) correct += 1;
    else {
      const key = `${own}\u0000${predicted}`;
      confusions.set(key, (confusions.get(key) || 0) + 1);
    }
    const p = perPhrase.get(own) || { correct: 0, total: 0 };
    p.total += 1;
    if (ok) p.correct += 1;
    perPhrase.set(own, p);
    intra.push(sameD);
  }

  intra.sort((a, b) => a - b);
  model.threshold = intra.length >= 3 ? quantile(intra, 0.9) * 1.35 : null;
  model.temperature = intra.length >= 2 ? Math.max(1e-6, quantile(intra, 0.5) * 0.15) : null;
  model.stats = {
    accuracy: evaluated ? correct / evaluated : null,
    evaluated,
    perPhrase,
    confusions: [...confusions].map(([key, count]) => {
      const [actual, predicted] = key.split('\u0000');
      return { actual, predicted, count };
    }).sort((a, b) => b.count - a.count),
  };
  onProgress?.(1);
  return model.stats;
}
