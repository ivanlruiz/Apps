// Puntos de la cara que usa la app y cómo pasarlos a un sistema de coordenadas
// propio de la cara, que no cambia al mover, girar o acercar la cabeza.
//
// Los índices son los de la malla de 478 puntos de MediaPipe Face Landmarker.

// Contorno exterior de los labios: de la comisura derecha (61) por arriba hasta
// la izquierda (291) y de vuelta por abajo.
export const OUTER = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146];
// Contorno interior (la abertura de la boca), en el mismo sentido.
export const INNER = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95];
// Mentón y debajo del labio inferior: siguen el movimiento de la mandíbula.
export const JAW = [152, 18, 200];

export const POINTS = [...OUTER, ...INNER, ...JAW];
export const N_POINTS = POINTS.length;

// Coeficientes de expresión de MediaPipe que tienen que ver con la boca.
export const BLENDSHAPES = [
  'jawOpen', 'mouthClose', 'mouthFunnel', 'mouthPucker',
  'mouthSmileLeft', 'mouthSmileRight', 'mouthStretchLeft', 'mouthStretchRight',
  'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower', 'mouthShrugUpper',
  'mouthPressLeft', 'mouthPressRight', 'mouthLowerDownLeft', 'mouthLowerDownRight',
  'mouthUpperUpLeft', 'mouthUpperUpRight', 'cheekPuff', 'jawForward',
];
export const N_BS = BLENDSHAPES.length;

// Un "fotograma" guardado es un Float32Array con las coordenadas x, y, z de
// cada punto de POINTS seguidas de los coeficientes de BLENDSHAPES.
export const BS_OFFSET = N_POINTS * 3;
export const FRAME_SIZE = BS_OFFSET + N_BS;

const at = (id) => POINTS.indexOf(id);
export const IX = {
  cornerR: at(61), cornerL: at(291), innerR: at(78), innerL: at(308),
  upperOut: at(0), lowerOut: at(17), upperIn: at(13), lowerIn: at(14),
  upperInR: at(82), lowerInR: at(87), upperInL: at(312), lowerInL: at(317),
  chin: at(152),
};
export const BS = Object.fromEntries(BLENDSHAPES.map((name, i) => [name, BS_OFFSET + i]));

// Puntos rígidos (no se mueven al hablar) que definen el sistema de la cara.
const EYE_R = 33;
const EYE_L = 263;
const EYE_RI = 133;
const EYE_LI = 362;
const NOSE_TIP = 1;
const SUBNASALE = 2;
const ALAR_R = 98;
const ALAR_L = 327;

const BS_INDEX = new Map(BLENDSHAPES.map((name, i) => [name, i]));
const DEG = 180 / Math.PI;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mean = (...ps) => scale(ps.reduce((acc, p) => [acc[0] + p[0], acc[1] + p[1], acc[2] + p[2]], [0, 0, 0]), 1 / ps.length);

/**
 * Convierte los puntos de una cara detectada en un fotograma de la app.
 *
 * @param {{x:number,y:number,z:number}[]} lm  478 puntos normalizados de MediaPipe.
 * @param {number} width   ancho de la imagen en píxeles.
 * @param {number} height  alto de la imagen en píxeles.
 * @param {{categoryName:string,score:number}[]} [categories]  coeficientes de expresión.
 * @returns {{data: Float32Array, img: Float32Array, view: {cx:number, cy:number, w:number, angle:number},
 *            pose: {yaw:number, pitch:number}, eyePx: number}}
 *   data: el fotograma (ver FRAME_SIZE), en unidades de "distancia entre los ojos".
 *   img: los puntos de POINTS en píxeles de la imagen (x, y), para dibujarlos.
 *   view: centro, ancho y giro de la boca en la imagen, para la vista ampliada.
 *   pose: hacia dónde mira la cara, en grados (0, 0 = de frente).
 *   eyePx: distancia entre los ojos en píxeles (para saber si la cara está lejos).
 */
export function frameFromLandmarks(lm, width, height, categories) {
  const v = (i) => [lm[i].x * width, lm[i].y * height, (lm[i].z || 0) * width];

  const eR = v(EYE_R);
  const eL = v(EYE_L);
  // Eje x: de un ojo al otro. La distancia entre los ojos es la unidad de medida.
  let ex = sub(eL, eR);
  const unit = norm(ex) || 1;
  ex = scale(ex, 1 / unit);
  // Eje y: hacia abajo, de los ojos a la base de la nariz, perpendicular a x.
  const eyes = mean(eR, eL, v(EYE_RI), v(EYE_LI));
  let ey = sub(v(SUBNASALE), eyes);
  ey = sub(ey, scale(ex, dot(ey, ex)));
  ey = scale(ey, 1 / (norm(ey) || 1));
  // Eje z: perpendicular a la cara.
  const ez = cross(ex, ey);
  // Origen: la base de la nariz, justo encima de la boca.
  const origin = mean(v(NOSE_TIP), v(SUBNASALE), v(ALAR_R), v(ALAR_L));

  const data = new Float32Array(FRAME_SIZE);
  const img = new Float32Array(N_POINTS * 2);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let k = 0; k < N_POINTS; k += 1) {
    const p = v(POINTS[k]);
    const d = sub(p, origin);
    data[k * 3] = dot(d, ex) / unit;
    data[k * 3 + 1] = dot(d, ey) / unit;
    data[k * 3 + 2] = dot(d, ez) / unit;
    img[k * 2] = p[0];
    img[k * 2 + 1] = p[1];
    if (k < OUTER.length) {
      minX = Math.min(minX, p[0]);
      maxX = Math.max(maxX, p[0]);
      minY = Math.min(minY, p[1]);
      maxY = Math.max(maxY, p[1]);
    }
  }

  if (categories) {
    for (const c of categories) {
      const k = BS_INDEX.get(c.categoryName);
      if (k !== undefined) data[BS_OFFSET + k] = c.score;
    }
  }

  const cR = v(61);
  const cL = v(291);
  return {
    data,
    img,
    view: {
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
      w: Math.max(Math.hypot(cL[0] - cR[0], cL[1] - cR[1]), maxX - minX, 1),
      angle: Math.atan2(eL[1] - eR[1], eL[0] - eR[0]),
    },
    pose: { yaw: Math.atan2(ez[0], ez[2]) * DEG, pitch: Math.atan2(ez[1], ez[2]) * DEG },
    eyePx: Math.hypot(eL[0] - eR[0], eL[1] - eR[1]),
  };
}

/** Centro y tamaño de una cara (en píxeles), para elegir entre varias caras. */
export function faceBox(lm, width, height) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of lm) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  return {
    cx: ((minX + maxX) / 2) * width,
    cy: ((minY + maxY) / 2) * height,
    w: (maxX - minX) * width,
    h: (maxY - minY) * height,
  };
}

/** Mediana, componente a componente, de varios fotogramas: la "boca en reposo". */
export function medianFrame(frames) {
  if (!frames.length) return null;
  const out = new Float32Array(FRAME_SIZE);
  const column = new Float32Array(frames.length);
  for (let i = 0; i < FRAME_SIZE; i += 1) {
    for (let j = 0; j < frames.length; j += 1) column[j] = frames[j][i];
    column.sort();
    const mid = column.length >> 1;
    out[i] = column.length % 2 ? column[mid] : (column[mid - 1] + column[mid]) / 2;
  }
  return out;
}
