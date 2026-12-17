// Detección de la cara con MediaPipe Face Landmarker, dentro del navegador.
// Las imágenes de la cámara o del video no salen del dispositivo.
//
// Se usa la versión 0.10.35: las 1.x envían estadísticas de uso a Google.

import { frameFromLandmarks, faceBox } from './geometry.js';

export const MP_VERSION = '0.10.35';
export const MP_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`;
export const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

// Tamaños reales (sin comprimir) para mostrar el progreso de la descarga.
const SIZES = {
  'vision_wasm_internal.wasm': 11153617,
  'vision_wasm_nosimd_internal.wasm': 10481398,
  'face_landmarker.task': 3758596,
};

async function download(url, onBytes) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`No se pudo descargar ${url.split('/').pop()} (HTTP ${res.status}).`);
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    onBytes(buf.length);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    onBytes(received);
  }
  const out = new Uint8Array(received);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

export class Tracker {
  /**
   * Descarga MediaPipe y el modelo de la cara (unos 6 MB la primera vez; después
   * quedan guardados) y prepara el detector.
   * @param {{onProgress?: (fraction:number) => void, gpu?: boolean}} options
   */
  static async create({ onProgress = () => {}, gpu = true } = {}) {
    const vision = await import(`${MP_BASE}/vision_bundle.mjs`);
    const fileset = await vision.FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`);
    const wasmName = fileset.wasmBinaryPath.split('/').pop();
    const total = (SIZES[wasmName] || SIZES['vision_wasm_internal.wasm']) + SIZES['face_landmarker.task'];
    const got = { wasm: 0, model: 0 };
    const report = () => onProgress(Math.min(0.99, (got.wasm + got.model) / total));
    const [wasm, model] = await Promise.all([
      download(fileset.wasmBinaryPath, (n) => { got.wasm = n; report(); }),
      download(MODEL_URL, (n) => { got.model = n; report(); }),
    ]);
    const wasmUrl = URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' }));
    const files = { ...fileset, wasmBinaryPath: wasmUrl };

    const options = (delegate) => ({
      baseOptions: { modelAssetBuffer: model.slice(), delegate },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: true,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
    let landmarker = null;
    let delegate = gpu ? 'GPU' : 'CPU';
    if (gpu) {
      try {
        landmarker = await vision.FaceLandmarker.createFromOptions(files, options('GPU'));
      } catch (err) {
        console.warn('MediaPipe no pudo usar la GPU; se usa la CPU.', err);
      }
    }
    if (!landmarker) {
      delegate = 'CPU';
      landmarker = await vision.FaceLandmarker.createFromOptions(files, options('CPU'));
    }
    onProgress(1);
    return new Tracker(landmarker, delegate);
  }

  constructor(landmarker, delegate) {
    this.landmarker = landmarker;
    this.delegate = delegate;
    this.numFaces = 1;
    this.lastTs = 0;
    this.target = null; // centro (en píxeles) de la cara que se está siguiendo
  }

  /** Cuántas caras busca a la vez (1 para la cámara; más para videos con varias personas). */
  async setNumFaces(n) {
    if (n === this.numFaces) return;
    await this.landmarker.setOptions({ numFaces: n });
    this.numFaces = n;
  }

  /** Sigue a la cara más cercana a este punto (en píxeles de la imagen), o a la más grande si es null. */
  setTarget(point) {
    this.target = point ? { cx: point.x, cy: point.y } : null;
  }

  /**
   * Busca la cara en un fotograma de video.
   * @returns {null | {frame: ReturnType<typeof frameFromLandmarks> | null, faces: number,
   *                   boxes: {cx:number, cy:number, w:number, h:number}[]}}
   */
  detect(source, timestamp = performance.now()) {
    const width = source.videoWidth || source.width;
    const height = source.videoHeight || source.height;
    if (!width || !height) return null;
    const ts = Math.max(this.lastTs + 1, Math.round(timestamp));
    this.lastTs = ts;
    const res = this.landmarker.detectForVideo(source, ts);
    const faces = res.faceLandmarks || [];
    if (!faces.length) return { frame: null, faces: 0, boxes: [] };
    const boxes = faces.map((lm) => faceBox(lm, width, height));
    let k = 0;
    if (faces.length > 1) {
      let best = Infinity;
      boxes.forEach((b, i) => {
        const score = this.target ? Math.hypot(b.cx - this.target.cx, b.cy - this.target.cy) : -b.w * b.h;
        if (score < best) { best = score; k = i; }
      });
    }
    if (this.target) this.target = { cx: boxes[k].cx, cy: boxes[k].cy };
    const frame = frameFromLandmarks(faces[k], width, height, res.faceBlendshapes?.[k]?.categories);
    return { frame, faces: faces.length, boxes, index: k };
  }

  close() {
    this.landmarker?.close();
    this.landmarker = null;
  }
}
