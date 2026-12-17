// La cámara: abrirla, analizar cada fotograma y avisar cuando se dice una frase.

import { featuresOf } from './features.js';
import { medianFrame } from './geometry.js';
import { Segmenter } from './segmenter.js';
import { drawOverlay } from './mouthview.js';

const BUFFER_MS = 15000; // fotogramas recientes que se guardan para recortar frases
const MARGIN_MS = 300; // margen que se guarda alrededor de cada frase

/** Explica en palabras sencillas por qué no se pudo abrir la cámara. */
export function cameraError(err) {
  if (!window.isSecureContext) return 'La cámara solo funciona si la página se abre con https://.';
  if (!navigator.mediaDevices?.getUserMedia) return 'Este navegador no permite usar la cámara.';
  switch (err?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'No hay permiso para usar la cámara. Actívalo en los ajustes del navegador para esta página y vuelve a intentarlo.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No se encontró ninguna cámara.';
    case 'NotReadableError':
    case 'AbortError':
      return 'La cámara está ocupada. Cierra las otras apps que la estén usando y vuelve a intentarlo.';
    default:
      return `No se pudo abrir la cámara (${err?.message || err}).`;
  }
}

/**
 * Llama a callback(now, mediaTime) con cada fotograma nuevo del video (mediaTime
 * en segundos). Devuelve la función para parar.
 */
export function onEachFrame(video, callback) {
  let stopped = false;
  if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) {
    let handle = 0;
    const step = (now, meta) => {
      if (stopped) return;
      callback(now, meta?.mediaTime ?? video.currentTime);
      handle = video.requestVideoFrameCallback(step);
    };
    handle = video.requestVideoFrameCallback(step);
    return () => {
      stopped = true;
      video.cancelVideoFrameCallback?.(handle);
    };
  }
  let last = -1;
  const step = (now) => {
    if (stopped) return;
    if (video.currentTime !== last && video.readyState >= 2) {
      last = video.currentTime;
      callback(now, video.currentTime);
    }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  return () => { stopped = true; };
}

export class CameraSession {
  /**
   * @param {object} o
   * @param {import('./tracker.js').Tracker} o.tracker
   * @param {HTMLVideoElement} o.video
   * @param {HTMLCanvasElement} o.overlay  canvas encima del video (contorno de labios).
   * @param {import('./mouthview.js').MouthView} o.mouth  vista ampliada de la boca.
   * @param {HTMLElement} o.stage  contenedor del video y el canvas (se refleja con la cámara frontal).
   * @param {(info:object) => void} [o.onFrame]
   * @param {() => void} [o.onStart]  empezó una frase.
   * @param {(segment:object) => void} [o.onSegment]  terminó una frase.
   * @param {() => void} [o.onCancel]  el movimiento era demasiado corto.
   */
  constructor(o) {
    Object.assign(this, { onFrame() {}, onStart() {}, onSegment() {}, onCancel() {} }, o);
    this.segmenter = new Segmenter({ sensitivity: o.sensitivity ?? 0.5 });
    this.buffer = [];
    this.stream = null;
    this.facing = o.facing || 'user';
    this.stopLoop = null;
    this.manualStart = null;
    this.lips = true;
  }

  get running() {
    return Boolean(this.stream);
  }

  async start(facing = this.facing) {
    this.stop();
    this.facing = facing;
    const big = facing === 'environment';
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: facing },
        width: { ideal: big ? 1280 : 640 },
        height: { ideal: big ? 720 : 480 },
        frameRate: { ideal: 30, max: 30 },
      },
    });
    const v = this.video;
    v.muted = true;
    v.playsInline = true;
    v.srcObject = this.stream;
    await v.play();
    this.stage?.classList.toggle('mirror', this.isMirrored);
    this.segmenter.reset();
    this.buffer = [];
    this.mouth?.reset();
    this.stopLoop = onEachFrame(v, (now) => this.tick(now));
  }

  /** La cámara frontal se muestra como un espejo, que es lo natural para verse. */
  get isMirrored() {
    const settings = this.stream?.getVideoTracks()[0]?.getSettings?.() || {};
    return (settings.facingMode || this.facing) !== 'environment';
  }

  async switchCamera() {
    await this.start(this.facing === 'user' ? 'environment' : 'user');
  }

  stop() {
    this.stopLoop?.();
    this.stopLoop = null;
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    this.video.srcObject = null;
    this.manualStart = null;
    drawOverlay(this.overlay, this.video, null);
    this.mouth?.reset();
  }

  setSensitivity(value) {
    this.segmenter.setSensitivity(value);
  }

  tick(now) {
    if (!this.stream) return;
    let det;
    try {
      det = this.tracker.detect(this.video, now);
    } catch (err) {
      console.error(err);
      return;
    }
    if (!det) return;
    const frame = det.frame;
    const ev = this.segmenter.push(now, frame ? featuresOf(frame.data) : null);
    this.buffer.push({ t: now, data: frame?.data ?? null, quiet: this.segmenter.quiet });
    while (this.buffer.length && now - this.buffer[0].t > BUFFER_MS) this.buffer.shift();

    drawOverlay(this.overlay, this.video, this.lips ? frame?.img : null, { fit: 'cover' });
    this.mouth?.draw(this.video, frame?.view ?? null, frame?.img ?? null, { mirror: this.isMirrored, lips: this.lips });

    this.onFrame({
      face: Boolean(frame),
      faces: det.faces,
      pose: frame?.pose,
      eyePx: frame?.eyePx,
      level: this.segmenter.meter,
      speaking: this.manualStart !== null || this.segmenter.state === 'speaking',
    });

    if (this.manualStart !== null || !ev) return;
    if (ev.type === 'start') this.onStart();
    else if (ev.type === 'cancel') this.onCancel();
    else if (ev.type === 'end') this.onSegment(this.extract(ev.start, ev.end));
  }

  /** Grabación manual: mientras se mantiene pulsado un botón. */
  beginManual() {
    this.manualStart = performance.now();
    this.onStart();
  }

  endManual() {
    if (this.manualStart === null) return null;
    const start = this.manualStart;
    const end = performance.now();
    this.manualStart = null;
    this.segmenter.reset();
    if (end - start < 250) {
      this.onCancel();
      return null;
    }
    const seg = this.extract(start, end);
    this.onSegment(seg);
    return seg;
  }

  /** Recorta del buffer los fotogramas de una frase y calcula la boca en reposo. */
  extract(start, end) {
    const samples = this.buffer
      .filter((s) => s.t >= start - MARGIN_MS && s.t <= end + MARGIN_MS)
      .map((s) => ({ t: s.t, data: s.data }));
    const quiet = (from) => this.buffer.filter((s) => s.quiet && s.data && s.t < start && s.t >= from).map((s) => s.data);
    let restFrames = quiet(start - 2500);
    if (restFrames.length < 3) restFrames = quiet(-Infinity);
    if (restFrames.length < 3) restFrames = samples.filter((s) => s.data).slice(0, 3).map((s) => s.data);
    return { start, end, samples, rest: medianFrame(restFrames.slice(-30)) };
  }
}
