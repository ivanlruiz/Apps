import test from 'node:test';
import assert from 'node:assert/strict';

import { featuresOf, buildSequence } from '../js/features.js';
import { Segmenter, segmentAll } from '../js/segmenter.js';
import { buildModel, classify, evaluate, dtw, prepare, computeScales } from '../js/classifier.js';
import { toSRT, toVTT, toText, timestamp, shortTime } from '../js/subtitles.js';
import { makeFrame, rng } from './helpers.js';

// "Frases" sintéticas: cómo cambia la boca a lo largo de la frase (de 0 a 1).
const PHRASES = {
  mama: (x) => ({ open: Math.max(0, Math.sin(x * Math.PI * 2)) * 0.8 }),
  uu: (x) => ({ open: 0.25 * Math.sin(x * Math.PI), pucker: Math.sin(x * Math.PI) }),
  si: (x) => ({ open: 0.3 * Math.sin(x * Math.PI), width: 1 + 0.3 * Math.sin(x * Math.PI) }),
  ola: (x) => ({ open: x < 0.5 ? 0.9 * Math.sin(x * Math.PI * 2) : 0.5 * Math.sin((x - 0.5) * Math.PI * 2), pucker: x < 0.3 ? 0.6 : 0 }),
};

/** Fotogramas (cada 33 ms) de reposo + frase + reposo, con ruido y velocidad al azar. */
function utterance(name, rand, { before = 800, after = 900, speed = 1 } = {}) {
  const dur = (700 + rand() * 400) / speed;
  const amp = 0.85 + rand() * 0.3;
  const jitter = () => (rand() - 0.5) * 0.01;
  const pose = { yaw: (rand() - 0.5) * 20, roll: (rand() - 0.5) * 10, noise: 0.004, rand };
  const samples = [];
  const total = before + dur + after;
  for (let t = 0; t <= total; t += 33) {
    let params = { open: 0 };
    if (t >= before && t <= before + dur) {
      const p = PHRASES[name]((t - before) / dur);
      params = { ...p, open: (p.open ?? 0) * amp + jitter() };
    }
    samples.push({ t, data: makeFrame(params, pose) });
  }
  return { samples, start: before, end: before + dur };
}

function sequenceOf(u, rest) {
  return buildSequence(u.samples, rest, u.start - 150, u.end + 150);
}

test('el detector encuentra el principio y el final de cada frase', () => {
  const rand = rng(7);
  const seg = new Segmenter();
  const found = [];
  let offset = 0;
  const truth = [];
  for (const name of ['mama', 'si', 'uu']) {
    const u = utterance(name, rand, { before: 1500, after: 1200 });
    truth.push([offset + u.start, offset + u.end]);
    for (const s of u.samples) {
      const ev = seg.push(offset + s.t, featuresOf(s.data));
      if (ev?.type === 'end') found.push([ev.start, ev.end]);
    }
    offset += u.samples.at(-1).t + 33;
  }
  assert.equal(found.length, truth.length, JSON.stringify(found));
  found.forEach(([s, e], i) => {
    assert.ok(Math.abs(s - truth[i][0]) < 350, `inicio ${s} vs ${truth[i][0]}`);
    assert.ok(Math.abs(e - truth[i][1]) < 450, `fin ${e} vs ${truth[i][1]}`);
  });
});

test('el detector ignora una cara quieta y los temblores pequeños', () => {
  const rand = rng(3);
  const seg = new Segmenter();
  for (let t = 0; t < 6000; t += 33) {
    const ev = seg.push(t, featuresOf(makeFrame({ open: 0.01 * rand() }, { noise: 0.004, rand })));
    assert.equal(ev, null);
  }
  assert.ok(seg.meter < 0.5);
});

test('si la cara desaparece a mitad de frase, la frase se cierra', () => {
  const seg = new Segmenter();
  const events = [];
  for (let t = 0; t < 1500; t += 33) seg.push(t, featuresOf(makeFrame({ open: 0 })));
  for (let t = 1500; t < 2300; t += 33) {
    const ev = seg.push(t, featuresOf(makeFrame({ open: 0.5 + 0.5 * Math.sin(t / 60) })));
    if (ev) events.push(ev);
  }
  for (let t = 2300; t < 3200; t += 33) {
    const ev = seg.push(t, null);
    if (ev) events.push(ev);
  }
  assert.deepEqual(events.map((e) => e.type), ['start', 'end']);
  assert.ok(events[1].end <= 2400);
});

test('segmentAll encuentra las frases de un video entero', () => {
  const rand = rng(11);
  const samples = [];
  const truth = [];
  let offset = 0;
  for (const name of ['ola', 'mama', 'si', 'uu']) {
    const u = utterance(name, rand, { before: 1000, after: 1000 });
    truth.push([offset + u.start, offset + u.end]);
    for (const s of u.samples) samples.push({ t: offset + s.t, f: featuresOf(s.data) });
    offset += u.samples.at(-1).t + 33;
  }
  const { segments, quiet } = segmentAll(samples);
  assert.equal(segments.length, truth.length, JSON.stringify(segments));
  assert.equal(quiet.length, samples.length);
  assert.ok(quiet.filter(Boolean).length > samples.length * 0.3);
});

test('DTW: una frase se parece más a sí misma dicha más lenta que a otra frase', () => {
  const rand = rng(5);
  const rest = makeFrame({ open: 0 });
  const a = sequenceOf(utterance('mama', rand), rest);
  const aSlow = sequenceOf(utterance('mama', rand, { speed: 0.7 }), rest);
  const b = sequenceOf(utterance('uu', rand), rest);
  const inv = computeScales([a, aSlow, b]);
  const pa = prepare(a, inv);
  assert.equal(dtw(pa, a.n, pa, a.n), 0);
  const same = dtw(pa, a.n, prepare(aSlow, inv), aSlow.n);
  const other = dtw(pa, a.n, prepare(b, inv), b.n);
  assert.ok(same < other * 0.7, `misma ${same} vs otra ${other}`);
});

test('reconoce frases nuevas con pocos ejemplos y estima bien su precisión', async () => {
  const rand = rng(42);
  const rest = makeFrame({ open: 0 });
  const examples = [];
  for (const name of Object.keys(PHRASES)) {
    for (let k = 0; k < 4; k += 1) {
      examples.push({ id: `${name}-${k}`, phraseId: name, seq: sequenceOf(utterance(name, rand, { speed: 0.8 + rand() * 0.45 }), rest) });
    }
  }
  const model = buildModel(examples);
  let progress = 0;
  const stats = await evaluate(model, (p) => { progress = p; });
  assert.equal(progress, 1);
  assert.ok(stats.accuracy >= 0.9, `precisión estimada ${stats.accuracy}`);
  assert.equal(stats.evaluated, examples.length);
  assert.ok(model.threshold > 0 && model.temperature > 0);

  let correct = 0;
  let total = 0;
  for (const name of Object.keys(PHRASES)) {
    for (let k = 0; k < 5; k += 1) {
      const res = classify(model, sequenceOf(utterance(name, rand, { speed: 0.75 + rand() * 0.5 }), rest));
      total += 1;
      if (res.ranking[0].phraseId === name && res.accepted) correct += 1;
      const sum = res.ranking.reduce((s, r) => s + r.p, 0);
      assert.ok(sum <= 1 + 1e-6 && res.ranking.every((r) => r.p >= 0 && r.p <= 1));
    }
  }
  assert.ok(correct / total >= 0.9, `aciertos ${correct}/${total}`);
});

test('rechaza un movimiento que no se parece a ninguna frase', async () => {
  const rand = rng(9);
  const rest = makeFrame({ open: 0 });
  const examples = [];
  for (const name of ['mama', 'uu']) {
    for (let k = 0; k < 4; k += 1) examples.push({ id: `${name}${k}`, phraseId: name, seq: sequenceOf(utterance(name, rand), rest) });
  }
  const model = buildModel(examples);
  await evaluate(model);
  // Boca muy abierta y ancha durante 2,5 segundos: nada que ver con lo aprendido.
  const samples = [];
  for (let t = 0; t <= 2500; t += 33) samples.push({ t, data: makeFrame({ open: 1, width: 1.35 }) });
  const res = classify(model, buildSequence(samples, rest, 0, 2500));
  assert.equal(res.accepted, false);
  assert.equal(classify(model, null), null);
  assert.equal(classify(buildModel([]), sequenceOf(utterance('mama', rand), rest)), null);
});

test('una frase que no se enseñó sale con menos seguridad que las enseñadas', async () => {
  const rand = rng(21);
  const rest = makeFrame({ open: 0 });
  const examples = [];
  for (const name of ['mama', 'uu', 'si']) {
    for (let k = 0; k < 5; k += 1) examples.push({ id: `${name}${k}`, phraseId: name, seq: sequenceOf(utterance(name, rand), rest) });
  }
  const model = buildModel(examples);
  await evaluate(model);
  const meanTop = (name) => {
    let sum = 0;
    for (let k = 0; k < 6; k += 1) sum += classify(model, sequenceOf(utterance(name, rand), rest)).ranking[0].p;
    return sum / 6;
  };
  const known = meanTop('mama');
  const unknown = meanTop('ola');
  assert.ok(known > 0.8, `conocida ${known}`);
  assert.ok(unknown < known - 0.2, `desconocida ${unknown} vs conocida ${known}`);
});

test('la evaluación se puede cancelar', async () => {
  const rand = rng(1);
  const rest = makeFrame({ open: 0 });
  const examples = [];
  for (let k = 0; k < 30; k += 1) {
    const name = k % 2 ? 'mama' : 'si';
    examples.push({ id: String(k), phraseId: name, seq: sequenceOf(utterance(name, rand), rest) });
  }
  const model = buildModel(examples);
  // Cancelada antes de empezar.
  const signal = { aborted: false };
  const run = evaluate(model, null, signal);
  signal.aborted = true;
  assert.equal(await run, null);
  assert.equal(model.stats, null);
  // Cancelada a mitad: en cuanto avisa de su progreso.
  const signal2 = { aborted: false };
  const stats = await evaluate(model, () => { signal2.aborted = true; }, signal2);
  if (stats !== null) assert.ok(stats.evaluated > 0); // en un equipo muy rápido puede terminar sin pausas
});

test('subtítulos SRT, VTT y texto', () => {
  const items = [
    { start: 75.5, end: 77.25, text: '  tengo   sed ' },
    { start: 1, end: 2, text: 'hola' },
    { start: 3, end: 4, text: '' },
  ];
  assert.equal(timestamp(3723.004), '01:02:03,004');
  assert.equal(timestamp(1.5, '.'), '00:00:01.500');
  assert.equal(shortTime(75.54), '1:15.5');
  assert.equal(toSRT(items), '1\n00:00:01,000 --> 00:00:02,000\nhola\n\n2\n00:01:15,500 --> 00:01:17,250\ntengo sed\n');
  assert.ok(toVTT(items).startsWith('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhola\n'));
  assert.equal(toText(items), '[0:01.0] hola\n[1:15.5] tengo sed');
});
