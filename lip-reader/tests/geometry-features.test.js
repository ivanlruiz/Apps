import test from 'node:test';
import assert from 'node:assert/strict';

import { frameFromLandmarks, medianFrame, FRAME_SIZE, faceBox } from '../js/geometry.js';
import { featuresOf, buildSequence, F, N_FEAT, RATE } from '../js/features.js';
import { syntheticFace, toLandmarks, makeFrame } from './helpers.js';

const maxDiff = (a, b) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);

test('el fotograma no cambia al girar, mover o acercar la cara', () => {
  const face = syntheticFace({ open: 0.4, width: 1.1 });
  const ref = frameFromLandmarks(toLandmarks(face), 640, 480).data;
  const poses = [
    { yaw: 25 },
    { roll: -15, scale: 120, tx: 200 },
    { pitch: 15, yaw: -20, roll: 8, scale: 300, ty: 300 },
    { W: 1280, H: 720, tx: 900, ty: 400, scale: 260 },
  ];
  for (const pose of poses) {
    const f = frameFromLandmarks(toLandmarks(face, pose), pose.W ?? 640, pose.H ?? 480).data;
    assert.ok(maxDiff(f, ref) < 1e-4, `pose ${JSON.stringify(pose)}: ${maxDiff(f, ref)}`);
  }
});

test('la vista de la boca sigue el giro de la cabeza', () => {
  const face = syntheticFace();
  const straight = frameFromLandmarks(toLandmarks(face), 640, 480);
  const tilted = frameFromLandmarks(toLandmarks(face, { roll: 30 }), 640, 480);
  assert.ok(Math.abs(straight.view.angle) < 1e-6);
  assert.ok(Math.abs(tilted.view.angle - Math.PI / 6) < 1e-3);
  assert.ok(Math.abs(straight.pose.yaw) < 1e-3);
  const turned = frameFromLandmarks(toLandmarks(face, { yaw: 30 }), 640, 480);
  assert.ok(Math.abs(Math.abs(turned.pose.yaw) - 30) < 1, `yaw ${turned.pose.yaw}`);
  assert.ok(Math.abs(straight.eyePx - 200) < 1e-3);
  const box = faceBox(toLandmarks(face), 640, 480);
  assert.ok(box.w > 150 && box.h > 200);
});

test('los coeficientes de expresión van al final del fotograma', () => {
  const lm = toLandmarks(syntheticFace());
  const { data } = frameFromLandmarks(lm, 640, 480, [
    { categoryName: 'jawOpen', score: 0.7 },
    { categoryName: 'eyeBlinkLeft', score: 0.9 },
  ]);
  assert.equal(data.length, FRAME_SIZE);
  const f = featuresOf(data);
  assert.ok(Math.abs(f[F.jawOpen] - 0.7) < 1e-6);
});

test('las medidas reflejan si la boca está abierta, ancha o redondeada', () => {
  const closed = featuresOf(makeFrame({ open: 0 }));
  const open = featuresOf(makeFrame({ open: 1 }));
  const wide = featuresOf(makeFrame({ width: 1.3 }));
  const round = featuresOf(makeFrame({ pucker: 1, open: 0.3 }));
  assert.equal(closed.length, N_FEAT);
  assert.ok(open[F.innerHeight] > closed[F.innerHeight] + 0.15);
  assert.ok(open[F.innerArea] > closed[F.innerArea] * 5);
  assert.ok(open[F.chinY] > closed[F.chinY] + 0.2);
  assert.ok(wide[F.outerWidth] > closed[F.outerWidth] + 0.15);
  assert.ok(round[F.outerWidth] < closed[F.outerWidth] - 0.1);
  assert.ok(round[F.protrusion] < closed[F.protrusion] - 0.03);
});

test('buildSequence remuestrea, resta el reposo y mide los huecos sin cara', () => {
  const rest = makeFrame({ open: 0 });
  const samples = [];
  for (let t = 0; t <= 1000; t += 33) {
    const open = t >= 400 && t <= 600 ? 0.8 : 0;
    samples.push({ t, data: t > 700 && t < 820 ? null : makeFrame({ open }) });
  }
  const seq = buildSequence(samples, rest, 200, 900);
  assert.equal(seq.n, Math.round(0.7 * RATE) + 1);
  assert.equal(seq.data.length, seq.n * N_FEAT);
  // Al principio la boca está en reposo: diferencia casi nula.
  assert.ok(Math.abs(seq.data[0 * N_FEAT + F.innerHeight]) < 1e-3);
  // En el medio (t = 500) la boca está abierta.
  const mid = Math.round(0.3 * RATE);
  assert.ok(seq.data[mid * N_FEAT + F.innerHeight] > 0.1);
  assert.ok(seq.maxGap >= 120 && seq.maxGap < 200, `maxGap ${seq.maxGap}`);
  assert.equal(buildSequence([{ t: 0, data: rest }], rest, 0, 500), null);
});

test('medianFrame calcula la boca en reposo sin dejarse llevar por un fotograma raro', () => {
  const frames = [makeFrame({ open: 0 }), makeFrame({ open: 0.02 }), makeFrame({ open: 1 })];
  const m = featuresOf(medianFrame(frames));
  assert.ok(m[F.innerHeight] < 0.05);
  assert.equal(medianFrame([]), null);
});
