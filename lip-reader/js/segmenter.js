// Detecta cuándo empieza y termina una frase mirando cuánto se mueve la boca.
//
// Se calcula la "actividad" de la boca (la velocidad de sus medidas) y se compara
// con el nivel de reposo, que se va aprendiendo solo: así funciona igual con una
// cámara que tiembla mucho que con una muy estable.

import { ACTIVITY, F, TYPICAL } from './features.js';

// Actividad mínima para considerar que la boca se mueve, aunque el reposo sea
// perfecto (por ejemplo, en un video muy estable).
const ABS_ON = 4;
const FLOOR_WINDOW = 8000; // ms de historia para estimar el nivel de reposo
const CALIBRATION = 600; // ms que hay que ver una cara antes de empezar a detectar

const DEFAULTS = {
  sensitivity: 0.5, // 0 = poco sensible, 1 = muy sensible
  minDur: 250, // una frase dura al menos esto (ms)
  maxDur: 8000, // y como mucho esto
  hangover: 600, // silencio que hace falta para dar la frase por terminada
  preroll: 200, // margen que se añade antes del inicio
  postroll: 150, // y después del final
  confirm: 120, // el movimiento tiene que durar esto para empezar una frase
  floor: null, // nivel de reposo fijo (para analizar un video entero)
};

export class Segmenter {
  constructor(options = {}) {
    this.opts = { ...DEFAULTS, ...options };
    this.reset();
  }

  reset() {
    this.state = 'idle';
    this.level = 0;
    this.quiet = false;
    this.smooth = null;
    this.prevSmooth = null;
    this.prevT = null;
    this.rest = null;
    this.history = [];
    this.floor = this.opts.floor;
    this.faceSince = null;
    this.lastFaceT = null;
    this.missingSince = null;
    this.start = 0;
    this.pendingT = 0;
    this.lastActive = 0;
  }

  setSensitivity(value) {
    this.opts.sensitivity = Math.min(1, Math.max(0, value));
  }

  get thresholds() {
    const k = 1 + 4 * (1 - this.opts.sensitivity);
    const floor = this.floor ?? ABS_ON / 2;
    const absOn = ABS_ON * (0.5 + (1 - this.opts.sensitivity));
    return {
      on: Math.max(floor * (1 + k), absOn),
      off: Math.max(floor * (1 + k / 2), absOn * 0.6),
    };
  }

  /** Nivel de actividad entre 0 y 1, para dibujar un medidor. */
  get meter() {
    const { on } = this.thresholds;
    return Math.min(1, this.level / (on * 2));
  }

  /**
   * Añade un fotograma.
   * @param {number} t  tiempo en ms.
   * @param {Float32Array|null} f  medidas del fotograma (featuresOf) o null si no hay cara.
   * @returns {null | {type:'start', t:number} | {type:'end', start:number, end:number} | {type:'cancel'}}
   */
  push(t, f) {
    if (!f) return this.noFace(t);
    if (this.missingSince !== null && t - this.missingSince > 300) {
      // La cara volvió después de un rato: el movimiento anterior ya no sirve.
      this.prevSmooth = null;
      this.smooth = null;
    }
    this.missingSince = null;
    this.lastFaceT = t;
    if (this.faceSince === null) this.faceSince = t;

    const dt = this.prevT === null ? 0 : Math.min(200, Math.max(1, t - this.prevT));
    this.prevT = t;

    if (!this.smooth) {
      this.smooth = Float32Array.from(f);
    } else {
      const a = 1 - Math.exp(-dt / 50);
      for (let d = 0; d < f.length; d += 1) this.smooth[d] += a * (f[d] - this.smooth[d]);
    }

    let velocity = 0;
    if (this.prevSmooth && dt > 0) {
      let s = 0;
      for (const { i, s: sc } of ACTIVITY) {
        const v = (this.smooth[i] - this.prevSmooth[i]) / sc / (dt / 1000);
        s += v * v;
      }
      velocity = Math.sqrt(s / ACTIVITY.length);
    }
    this.prevSmooth = Float32Array.from(this.smooth);
    this.level += (1 - Math.exp(-dt / 100)) * (velocity - this.level);

    if (this.opts.floor === null) this.updateFloor(t);
    const { on, off } = this.thresholds;

    // Boca abierta y quieta (por ejemplo, una "a" larga): sigue siendo habla.
    let open = 0;
    if (this.rest) {
      open = (Math.abs(this.smooth[F.innerArea] - this.rest[F.innerArea]) / TYPICAL[F.innerArea]
        + Math.abs(this.smooth[F.jawOpen] - this.rest[F.jawOpen]) / TYPICAL[F.jawOpen]) / 2;
    }
    const active = this.level > off || open > 2.5;
    this.quiet = this.state === 'idle' && this.level < off && open < 1.5;
    if (this.quiet) {
      if (!this.rest) this.rest = Float32Array.from(this.smooth);
      const a = 1 - Math.exp(-dt / 400);
      for (let d = 0; d < this.rest.length; d += 1) this.rest[d] += a * (this.smooth[d] - this.rest[d]);
    }

    const ready = t - this.faceSince >= CALIBRATION || this.opts.floor !== null;
    switch (this.state) {
      case 'idle':
        if (ready && this.level > on) {
          this.state = 'pending';
          this.pendingT = t;
        }
        return null;
      case 'pending':
        if (!active) {
          this.state = 'idle';
          return null;
        }
        if (t - this.pendingT >= this.opts.confirm) {
          this.state = 'speaking';
          this.start = Math.max(this.faceSince, this.pendingT - this.opts.preroll);
          this.lastActive = t;
          return { type: 'start', t: this.start };
        }
        return null;
      default: // 'speaking'
        if (active) this.lastActive = t;
        if (t - this.lastActive > this.opts.hangover) return this.finish(this.lastActive + this.opts.postroll);
        if (t - this.start > this.opts.maxDur) return this.finish(t);
        return null;
    }
  }

  /** Termina la frase en curso (por ejemplo, al parar la cámara). */
  flush(t) {
    if (this.state === 'speaking') return this.finish(Math.min(t, this.lastActive + this.opts.postroll));
    this.state = 'idle';
    return null;
  }

  noFace(t) {
    this.quiet = false;
    if (this.missingSince === null) this.missingSince = t;
    if (this.state === 'pending') this.state = 'idle';
    if (this.state === 'speaking' && t - this.missingSince > 500) {
      return this.finish(Math.min(this.lastFaceT ?? t, this.lastActive + this.opts.postroll));
    }
    if (t - this.missingSince > 1000) this.faceSince = null;
    return null;
  }

  finish(end) {
    this.state = 'idle';
    if (end - this.start < this.opts.minDur) return { type: 'cancel' };
    return { type: 'end', start: this.start, end };
  }

  updateFloor(t) {
    this.history.push([t, this.level]);
    while (this.history.length && t - this.history[0][0] > FLOOR_WINDOW) this.history.shift();
    if (this.history.length < 8) return;
    const values = this.history.map((h) => h[1]).sort((a, b) => a - b);
    const p = values[Math.floor(values.length * 0.2)];
    this.floor = this.floor === null ? p : this.floor + 0.1 * (p - this.floor);
  }
}

/**
 * Busca las frases de un video ya analizado.
 *
 * @param {{t:number, f:Float32Array|null}[]} samples  medidas por fotograma, ordenadas por tiempo.
 * @returns {{segments: {start:number, end:number}[], quiet: boolean[]}}
 *   quiet[i] indica si en el fotograma i la boca estaba en reposo.
 */
export function segmentAll(samples, options = {}) {
  // Primera pasada: nivel de actividad de cada fotograma, para estimar el reposo.
  const probe = new Segmenter({ ...options, floor: Infinity });
  const levels = [];
  for (const s of samples) {
    probe.push(s.t, s.f);
    if (s.f) levels.push(probe.level);
  }
  levels.sort((a, b) => a - b);
  const floor = levels.length ? levels[Math.floor(levels.length * 0.15)] : 0;

  const seg = new Segmenter({ ...options, floor });
  const segments = [];
  const quiet = [];
  for (const s of samples) {
    const ev = seg.push(s.t, s.f);
    quiet.push(seg.quiet);
    if (ev?.type === 'end') segments.push({ start: ev.start, end: ev.end });
  }
  const last = samples.at(-1);
  const ev = last ? seg.flush(last.t) : null;
  if (ev?.type === 'end') segments.push({ start: ev.start, end: ev.end });
  return { segments, quiet };
}
