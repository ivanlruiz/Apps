// Arranque de la app: datos compartidos, pestañas y detector de caras.

import { Store, exampleSamples } from './store.js';
import { buildSequence } from './features.js';
import { buildModel, classify, evaluate } from './classifier.js';
import { Tracker, MP_VERSION } from './tracker.js';
import { $, $$, toast } from './ui.js';
import { initLive } from './live.js';
import { initTrain } from './train.js';
import { initVideo } from './video.js';
import { initSettings } from './settings.js';

export const APP_VERSION = '1.0.0';

const SETTINGS_KEY = 'lector-de-labios:ajustes';
const DEFAULT_SETTINGS = {
  speak: true,
  voice: '',
  rate: 1,
  sensitivity: 0.5,
  reps: 5,
  lips: true,
  gpu: true,
  facing: 'user',
};

function loadSettings() {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

class App extends EventTarget {
  constructor() {
    super();
    this.settings = loadSettings();
    this.store = null;
    this.phrases = [];
    this.examples = [];
    this.model = null;
    this.stats = null;
    this.evaluating = false;
    this.seqCache = new Map();
    this.tracker = null;
    this.trackerPromise = null;
    this.evalSignal = null;
    this.evalTimer = 0;
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  saveSettings(changes = {}) {
    Object.assign(this.settings, changes);
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      // Navegación privada: los ajustes duran hasta cerrar la página.
    }
    this.emit('settings');
  }

  phrase(id) {
    return this.phrases.find((p) => p.id === id) || null;
  }

  examplesOf(phraseId) {
    return this.examples.filter((e) => e.phraseId === phraseId);
  }

  /** Frases con al menos un ejemplo: las que se pueden reconocer. */
  get trained() {
    const ids = new Set(this.examples.map((e) => e.phraseId));
    return this.phrases.filter((p) => ids.has(p.id));
  }

  /** Vuelve a leer las frases y ejemplos guardados y rehace el modelo. */
  async reload() {
    [this.phrases, this.examples] = await Promise.all([this.store.phrases(), this.store.examples()]);
    const items = [];
    const alive = new Set();
    for (const ex of this.examples) {
      if (!this.phrase(ex.phraseId)) continue;
      alive.add(ex.id);
      if (!this.seqCache.has(ex.id)) this.seqCache.set(ex.id, buildSequence(exampleSamples(ex), ex.rest, 0, ex.duration));
      const seq = this.seqCache.get(ex.id);
      if (seq) items.push({ id: ex.id, phraseId: ex.phraseId, seq });
    }
    for (const id of this.seqCache.keys()) if (!alive.has(id)) this.seqCache.delete(id);
    this.model = items.length ? buildModel(items) : null;
    this.stats = null;
    this.emit('data');
    this.evaluateLater();
  }

  /** Calcula la precisión estimada sin bloquear la pantalla. */
  evaluateLater() {
    if (this.evalSignal) this.evalSignal.aborted = true;
    clearTimeout(this.evalTimer);
    const model = this.model;
    if (!model) {
      this.evaluating = false;
      this.emit('stats');
      return;
    }
    const signal = { aborted: false };
    this.evalSignal = signal;
    this.evaluating = true;
    this.emit('stats');
    this.evalTimer = setTimeout(async () => {
      const stats = await evaluate(model, (p) => this.emit('evalprogress', p), signal);
      if (signal.aborted || model !== this.model) return;
      this.stats = stats;
      this.evaluating = false;
      this.emit('stats');
    }, 400);
  }

  /**
   * Reconoce una secuencia de medidas.
   * @returns {null | {phrase:object, p:number, accepted:boolean, alternatives:{phrase:object, p:number}[]}}
   */
  recognize(seq) {
    const res = classify(this.model, seq);
    if (!res) return null;
    const ranked = res.ranking.map((r) => ({ phrase: this.phrase(r.phraseId), p: r.p })).filter((r) => r.phrase);
    if (!ranked.length) return null;
    return { phrase: ranked[0].phrase, p: ranked[0].p, accepted: res.accepted, alternatives: ranked.slice(1, 4) };
  }

  /** Descarga y prepara MediaPipe la primera vez que se necesita. */
  async ensureTracker() {
    if (this.tracker) return this.tracker;
    if (!this.trackerPromise) {
      const loader = $('#loader');
      const bar = $('#loader-bar');
      bar.style.width = '0%';
      loader.hidden = false;
      this.trackerPromise = Tracker.create({
        gpu: this.settings.gpu,
        onProgress: (p) => { bar.style.width = `${Math.round(p * 100)}%`; },
      }).then((tracker) => {
        this.tracker = tracker;
        this.emit('tracker');
        return tracker;
      }).catch((err) => {
        this.trackerPromise = null;
        console.error(err);
        throw new Error(navigator.onLine === false
          ? 'Hace falta internet la primera vez para descargar el detector de caras.'
          : `No se pudo preparar el detector de caras: ${err.message || err}`);
      }).finally(() => {
        loader.hidden = true;
      });
    }
    return this.trackerPromise;
  }
}

export const app = new App();

// ---------------------------------------------------------------------------
// Pestañas
// ---------------------------------------------------------------------------

const VIEWS = ['vivo', 'video', 'frases', 'ajustes'];
const modules = {};
let current = null;

function show(name) {
  if (!VIEWS.includes(name)) name = 'vivo';
  if (name === current) return;
  if (current) modules[current]?.hide?.();
  current = name;
  for (const v of VIEWS) {
    $(`#view-${v}`).hidden = v !== name;
    const tab = $(`#tab-${v}`);
    tab.setAttribute('aria-selected', String(v === name));
    tab.tabIndex = v === name ? 0 : -1;
  }
  if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
  modules[name]?.show?.();
  window.scrollTo(0, 0);
}

function initTabs() {
  for (const tab of $$('.tabs [data-tab]')) tab.addEventListener('click', () => show(tab.dataset.tab));
  $('.tabs').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const i = VIEWS.indexOf(current) + (e.key === 'ArrowRight' ? 1 : -1);
    const next = VIEWS[(i + VIEWS.length) % VIEWS.length];
    show(next);
    $(`#tab-${next}`).focus();
  });
  document.addEventListener('click', (e) => {
    const go = e.target.closest('[data-goto]');
    if (go) show(go.dataset.goto);
  });
  window.addEventListener('hashchange', () => show(location.hash.slice(1)));
}

async function main() {
  initTabs();
  app.store = await Store.open();
  if (!app.store.persistent) toast('Este navegador no deja guardar datos: las frases se perderán al cerrar la página.', { error: true, ms: 8000 });

  modules.vivo = initLive(app);
  modules.video = initVideo(app);
  modules.frases = initTrain(app);
  modules.ajustes = initSettings(app, { version: `${APP_VERSION} · MediaPipe ${MP_VERSION}` });

  await app.reload();
  const fromHash = location.hash.slice(1);
  show(VIEWS.includes(fromHash) ? fromHash : (app.trained.length ? 'vivo' : 'frases'));

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) modules[current]?.hide?.();
    else modules[current]?.show?.();
  });

  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Sin modo sin conexión:', err));
  }
}

main().catch((err) => {
  console.error(err);
  toast(`Error al iniciar: ${err.message || err}`, { error: true, ms: 10000 });
});
