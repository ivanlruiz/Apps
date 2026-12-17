// Prueba la app entera en Chromium, con MediaPipe de verdad y una cara sintética:
// enseñar frases con la cámara, leerlas en vivo, transcribir videos, frases que no
// se enseñaron, aprender de un video y la copia de seguridad.
//
//   python3 tests/e2e/make_videos.py      (una vez: genera tests/e2e/media/)
//   node tests/e2e/e2e.mjs
//
// Necesita Playwright con Chromium (npm install --no-save playwright && npx playwright install chromium).
// Con SHOTS=carpeta guarda capturas de pantalla.

import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFileSync, statSync, createReadStream, mkdtempSync, rmSync, existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';

const { chromium } = createRequire(import.meta.url)('playwright');

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const MEDIA = path.join(import.meta.dirname, 'media');
const SHOTS = process.env.SHOTS || '';
if (!existsSync(path.join(MEDIA, 'truth.json'))) {
  console.error('Faltan los videos de prueba: ejecuta antes python3 tests/e2e/make_videos.py');
  process.exit(1);
}
const truth = JSON.parse(readFileSync(path.join(MEDIA, 'truth.json'), 'utf8'));

// ---------------------------------------------------------------------------
// Servidor de la app (y de los videos de la cámara falsa, en /__media__/)
// ---------------------------------------------------------------------------

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json',
  '.json': 'application/json', '.webm': 'video/webm', '.mp4': 'video/mp4',
};

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const file = url.pathname.startsWith('/__media__/')
    ? path.join(MEDIA, path.basename(url.pathname))
    : path.join(ROOT, path.normalize(url.pathname === '/' ? '/index.html' : url.pathname));
  if (!file.startsWith(ROOT) || !existsSync(file) || statSync(file).isDirectory()) {
    res.writeHead(404).end();
    return;
  }
  const size = statSync(file).size;
  const type = TYPES[path.extname(file)] || 'application/octet-stream';
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (range) {
    const start = Number(range[1] || 0);
    const end = range[2] ? Number(range[2]) : size - 1;
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' });
    createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' });
    createReadStream(file).pipe(res);
  }
});
await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
const APP = `http://127.0.0.1:${server.address().port}/`;

// ---------------------------------------------------------------------------
// Navegador
// ---------------------------------------------------------------------------

const PROFILE = mkdtempSync(path.join(os.tmpdir(), 'lector-e2e-'));
const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1,localhost' } : undefined;

/** Abre la app con una cámara falsa que muestra el video `camera` (o sin cámara). */
async function open(camera = null) {
  const context = await chromium.launchPersistentContext(PROFILE, {
    proxy,
    viewport: { width: 390, height: 844 },
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  // Sin tarjeta gráfica de verdad, MediaPipe va más rápido en la CPU.
  await context.addInitScript(() => {
    const k = 'lector-de-labios:ajustes';
    localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k) || '{}'), gpu: false }));
  });
  if (camera) {
    await context.addInitScript((src) => {
      navigator.mediaDevices.getUserMedia = async () => {
        const v = document.createElement('video');
        Object.assign(v, { src, muted: true, loop: true, playsInline: true });
        v.style.cssText = 'position:fixed;left:-50px;top:0;width:10px;height:10px';
        document.documentElement.append(v);
        await v.play();
        const stream = v.captureStream();
        const track = stream.getVideoTracks()[0];
        const stop = track.stop.bind(track);
        track.stop = () => { stop(); v.pause(); v.remove(); };
        return stream;
      };
    }, `/__media__/${camera}`);
  }
  const page = context.pages()[0] || await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { context, page, errors };
}

async function close({ context, errors }) {
  await context.close();
  assert.deepEqual(errors, [], 'errores de JavaScript en la página');
}

const shot = async (page, name, fullPage = false) => {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage });
};

/** Distancia de edición entre dos listas de palabras. */
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i ? (j ? 0 : i) : j)));
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return d[a.length][b.length];
}

const step = (name) => console.log(`\n▶ ${name}`);

async function liveRead(camera) {
  const s = await open(camera);
  await s.page.goto(`${APP}#vivo`);
  await s.page.click('#live-start');
  await s.page.waitForTimeout(truth[camera].duration * 1000 + 2500);
  const read = (await s.page.$$eval('#live-history li .h-text', (els) => els.map((e) => e.firstChild.textContent))).reverse();
  return { s, read };
}

async function analyzeVideo(page, file) {
  await page.goto(`${APP}#video`);
  await page.setInputFiles('#video-file', path.join(MEDIA, file));
  await page.waitForFunction(() => document.querySelector('#video-el').readyState >= 1);
  await page.click('#video-analyze');
  await page.waitForFunction(() => /Se encontr|No se encontr/.test(document.querySelector('#video-status').textContent), null, { timeout: 180000 });
  return page.$$eval('#segments li', (lis) => lis.map((li) => ({
    start: li.querySelector('.seg-time').textContent,
    text: li.querySelector('.seg-text').value || '¿?',
  })));
}

const seconds = (label) => label.split(':').reduce((acc, x) => acc * 60 + Number(x), 0);

try {
  step('Enseñar «uno», «dos» y «tres» con la cámara');
  for (const name of ['uno', 'dos', 'tres']) {
    const s = await open(`train_${name}.webm`);
    await s.page.goto(`${APP}#frases`);
    await s.page.fill('#new-phrase', name);
    await s.page.press('#new-phrase', 'Enter');
    const row = s.page.locator('.phrase', { hasText: name });
    await row.getByRole('button', { name: /Grabar/ }).click();
    await s.page.waitForFunction(() => document.querySelector('#rec-dots').textContent.includes('¡Listo!'), null, { timeout: 60000 });
    if (name === 'dos') await shot(s.page, 'grabar');
    await s.page.click('#rec-done');
    await s.page.waitForSelector('#recorder:not([open])', { state: 'attached' });
    const meta = row.locator('.phrase-meta');
    await meta.filter({ hasText: /([5-9]|\d\d) ejemplos/ }).waitFor({ timeout: 10000 });
    console.log(`  ${name}: ${(await meta.innerText()).replace(/\s+/g, ' ')}`);
    await close(s);
  }

  step('Precisión estimada');
  {
    const s = await open();
    await s.page.goto(`${APP}#frases`);
    await s.page.waitForFunction(() => /%/.test(document.querySelector('#stats-num').textContent), null, { timeout: 30000 });
    const acc = await s.page.textContent('#stats-num');
    console.log(`  ${acc}`);
    assert.ok(parseInt(acc, 10) >= 90, `precisión estimada ${acc}`);
    await shot(s.page, 'frases', true);
    await close(s);
  }

  step('Leer en vivo');
  {
    const expected = truth['live_test.webm'].utterances.map((u) => u.text);
    const { s, read } = await liveRead('live_test.webm');
    console.log(`  esperado: ${expected.join(' ')}\n  leído:    ${read.join(' ')}`);
    assert.ok(editDistance(expected, read) <= 1, 'demasiados errores en vivo');
    await shot(s.page, 'en-vivo');
    await close(s);
  }

  step('Transcribir un video y exportar subtítulos');
  {
    const s = await open();
    const segs = await analyzeVideo(s.page, 'video_test.mp4');
    const expected = truth['video_test.mp4'].utterances;
    console.log(`  esperado: ${expected.map((u) => `${u.text}@${u.start.toFixed(1)}`).join(' ')}`);
    console.log(`  leído:    ${segs.map((x) => `${x.text}@${x.start}`).join(' ')}`);
    assert.equal(segs.length, expected.length, 'número de fragmentos');
    segs.forEach((x, i) => assert.ok(Math.abs(seconds(x.start) - expected[i].start) < 0.5, `inicio del fragmento ${i + 1}`));
    assert.ok(editDistance(expected.map((u) => u.text), segs.map((x) => x.text)) <= 1, 'demasiados errores en el video');
    const [download] = await Promise.all([s.page.waitForEvent('download'), s.page.click('#video-srt')]);
    const srt = readFileSync(await download.path(), 'utf8');
    assert.equal(download.suggestedFilename(), 'video_test.srt');
    assert.match(srt, /^1\n00:00:0\d,\d{3} --> 00:00:0\d,\d{3}\n\w+\n/);
    await shot(s.page, 'video', true);
    await close(s);
  }

  step('Una frase que no se enseñó («cuatro») y corregirla');
  {
    const { s, read } = await liveRead('mix_test.webm');
    console.log(`  esperado: uno ¿? dos ¿? tres ¿?\n  leído:    ${read.join(' ')}`);
    const knownOk = [0, 2, 4].filter((i) => read[i] === ['uno', 'dos', 'tres'][i / 2]).length;
    const unknownOk = [1, 3, 5].filter((i) => read[i] === '¿?').length;
    assert.ok(knownOk >= 2 && unknownOk >= 2, 'no distingue las frases que no se enseñaron');
    await s.page.locator('#live-history li.unsure').first().getByRole('button', { name: 'Corregir' }).click();
    await s.page.getByRole('button', { name: '+ Otra frase' }).click();
    await s.page.fill('dialog[open] input', 'cuatro');
    await s.page.getByRole('button', { name: 'Aprender' }).click();
    await s.page.waitForFunction(() => [...document.querySelectorAll('#live-history .h-text')].some((e) => e.textContent.startsWith('cuatro')));
    await close(s);
  }

  step('Enseñar desde un video y volver a reconocer');
  {
    const s = await open();
    const before = await analyzeVideo(s.page, 'mix_test.mp4');
    console.log(`  antes:    ${before.map((x) => x.text).join(' ')}`);
    const second = s.page.locator('#segments li').nth(1);
    await second.locator('.seg-text').fill('cuatro');
    await second.getByRole('button', { name: /Enseñar/ }).click();
    await s.page.waitForSelector('#segments li:nth-child(2) .btn.done');
    await s.page.click('#video-rerun');
    const after = await s.page.$$eval('#segments .seg-text', (els) => els.map((e) => e.value || '¿?'));
    console.log(`  después:  ${after.join(' ')}`);
    assert.ok(editDistance(['uno', 'cuatro', 'dos', 'cuatro', 'tres', 'cuatro'], after) <= 1, 'no aprendió del video');
    await close(s);
  }

  step('Copia de seguridad: guardar, borrar todo y cargar');
  {
    const s = await open();
    await s.page.goto(`${APP}#ajustes`);
    const [download] = await Promise.all([s.page.waitForEvent('download'), s.page.click('#set-export')]);
    const file = await download.path();
    const backup = JSON.parse(readFileSync(file, 'utf8'));
    console.log(`  ${backup.phrases.length} frases y ${backup.examples.length} ejemplos`);
    await s.page.click('#set-clear');
    await s.page.locator('dialog[open]').getByRole('button', { name: 'Borrar todo' }).click();
    await s.page.waitForFunction(() => document.querySelector('#set-storage').textContent.startsWith('0 frases'));
    await s.page.setInputFiles('#set-import', file);
    await s.page.waitForFunction(() => !document.querySelector('#set-storage').textContent.startsWith('0 frases'));
    const text = await s.page.textContent('#set-storage');
    assert.ok(text.startsWith(`${backup.phrases.length} frases y ${backup.examples.length} ejemplos`), text);
    await close(s);
  }
  console.log('\nTodo bien.');
} finally {
  server.close();
  rmSync(PROFILE, { recursive: true, force: true });
}
