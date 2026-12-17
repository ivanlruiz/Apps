// Dibujo: la vista ampliada de la boca (recortada, enderezada y estable) y el
// contorno de los labios encima del video.

import { OUTER, INNER } from './geometry.js';

const LIPS = 'rgba(255, 92, 138, 0.95)';
const INNER_START = OUTER.length;

function fitCanvas(canvas) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  return { w, h, dpr };
}

function contour(ctx, img, start, count) {
  ctx.beginPath();
  for (let k = 0; k <= count; k += 1) {
    const i = (start + (k % count)) * 2;
    if (k === 0) ctx.moveTo(img[i], img[i + 1]);
    else ctx.lineTo(img[i], img[i + 1]);
  }
  ctx.stroke();
}

function drawLips(ctx, img, lineWidth) {
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = LIPS;
  contour(ctx, img, 0, OUTER.length);
  contour(ctx, img, INNER_START, INNER.length);
}

/** Rectángulo donde se ve un video de srcW × srcH dentro de dstW × dstH ("contain" o "cover"). */
export function fitRect(srcW, srcH, dstW, dstH, mode = 'contain') {
  const k = mode === 'cover' ? Math.max(dstW / srcW, dstH / srcH) : Math.min(dstW / srcW, dstH / srcH);
  const w = srcW * k;
  const h = srcH * k;
  return { x: (dstW - w) / 2, y: (dstH - h) / 2, w, h, k };
}

export class MouthView {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.view = null;
  }

  reset() {
    this.view = null;
    const { w, h } = fitCanvas(this.canvas);
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, w, h);
  }

  /**
   * @param {CanvasImageSource} source  el video.
   * @param {{cx:number, cy:number, w:number, angle:number}|null} view  boca en la imagen.
   * @param {Float32Array|null} img  puntos de los labios en la imagen (para el contorno).
   */
  draw(source, view, img, { mirror = false, lips = true, smooth = true } = {}) {
    const { w: cw, h: ch } = fitCanvas(this.canvas);
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (!view) {
      ctx.clearRect(0, 0, cw, ch);
      return;
    }
    const prev = this.view;
    const jump = prev && Math.hypot(view.cx - prev.cx, view.cy - prev.cy) > prev.w;
    if (!prev || !smooth || jump) {
      this.view = { ...view };
    } else {
      const a = 0.35;
      this.view = {
        cx: prev.cx + a * (view.cx - prev.cx),
        cy: prev.cy + a * (view.cy - prev.cy),
        w: prev.w + a * (view.w - prev.w),
        angle: prev.angle + 0.3 * (view.angle - prev.angle),
      };
    }
    const v = this.view;
    const k = cw / (v.w * 2.1);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, cw, ch);
    ctx.translate(cw / 2, ch / 2);
    if (mirror) ctx.scale(-1, 1);
    ctx.scale(k, k);
    ctx.rotate(-v.angle);
    ctx.translate(-v.cx, -v.cy);
    try {
      ctx.drawImage(source, 0, 0);
    } catch {
      // El video todavía no tiene imagen.
    }
    if (lips && img) drawLips(ctx, img, 1.6 / k * (window.devicePixelRatio || 1));
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
}

/**
 * Dibuja el contorno de los labios en un canvas colocado encima de un <video>
 * que se muestra con object-fit "contain" o "cover".
 */
export function drawOverlay(canvas, video, img, { mirror = false, fit = 'contain' } = {}) {
  const { w, h } = fitCanvas(canvas);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!img || !video.videoWidth) return;
  const r = fitRect(video.videoWidth, video.videoHeight, w, h, fit);
  if (mirror) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  ctx.translate(r.x, r.y);
  ctx.scale(r.k, r.k);
  drawLips(ctx, img, (2 * (window.devicePixelRatio || 1)) / r.k);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/** Pasa un punto de la pantalla (relativo al elemento) a píxeles del video. */
export function toVideoPoint(video, x, y, { fit = 'contain', mirror = false } = {}) {
  const rect = video.getBoundingClientRect();
  const r = fitRect(video.videoWidth, video.videoHeight, rect.width, rect.height, fit);
  let px = (x - r.x) / r.k;
  if (mirror) px = video.videoWidth - px;
  return { x: px, y: (y - r.y) / r.k };
}

/**
 * Animación del contorno de los labios de un ejemplo guardado (sin imagen):
 * sirve para ver qué se grabó.
 */
export function drawLipShape(canvas, frame) {
  const { w, h } = fitCanvas(canvas);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!frame) return;
  // Centrado entre las comisuras, que casi no se mueven al hablar.
  const cx = (frame[0] + frame[10 * 3]) / 2;
  const cy = (frame[1] + frame[10 * 3 + 1]) / 2;
  const k = w / 1.1;
  ctx.translate(w / 2, h * 0.4);
  ctx.scale(k, k);
  ctx.translate(-cx, -cy);
  const img = new Float32Array((OUTER.length + INNER.length) * 2);
  for (let i = 0; i < OUTER.length + INNER.length; i += 1) {
    img[i * 2] = frame[i * 3];
    img[i * 2 + 1] = frame[i * 3 + 1];
  }
  drawLips(ctx, img, 2.5 / k);
}
