// Guarda las frases y sus ejemplos en el propio navegador (IndexedDB).
// Nada se envía a ningún servidor. La copia de seguridad es un archivo .json.

import { POINTS, BLENDSHAPES, FRAME_SIZE } from './geometry.js';

const DB_NAME = 'lector-de-labios';
const DB_VERSION = 1;
const FORMAT = 1;

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);
export const normalizeText = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const key = (text) => normalizeText(text).toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[¿?¡!.,;:]/g, '');

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Operación cancelada'));
  });
}

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('phrases', { keyPath: 'id' });
      const ex = db.createObjectStore('examples', { keyPath: 'id' });
      ex.createIndex('phraseId', 'phraseId');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('La base de datos está bloqueada por otra pestaña.'));
  });
}

// Float32Array <-> base64, para la copia de seguridad.
function toBase64(arr) {
  const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(text) {
  const s = atob(text);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) bytes[i] = s.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}

/**
 * Un ejemplo grabado:
 * { id, phraseId, createdAt, source: 'camera'|'video', duration (ms),
 *   times: Float32Array (ms desde el inicio de la frase; puede ser negativo por el margen),
 *   frames: Float32Array (times.length × FRAME_SIZE; NaN en los fotogramas sin cara),
 *   rest: Float32Array (FRAME_SIZE, la boca en reposo) }
 */
export function exampleFromSegment(segment, phraseId, source) {
  const n = segment.samples.length;
  const times = new Float32Array(n);
  const frames = new Float32Array(n * FRAME_SIZE).fill(NaN);
  segment.samples.forEach((s, i) => {
    times[i] = s.t - segment.start;
    if (s.data) frames.set(s.data, i * FRAME_SIZE);
  });
  return {
    id: uid(),
    phraseId,
    createdAt: Date.now(),
    source,
    duration: segment.end - segment.start,
    times,
    frames,
    rest: Float32Array.from(segment.rest ?? new Float32Array(FRAME_SIZE)),
  };
}

/** Fotogramas de un ejemplo, en el formato de buildSequence. */
export function exampleSamples(ex) {
  const out = [];
  for (let i = 0; i < ex.times.length; i += 1) {
    const data = ex.frames.subarray(i * FRAME_SIZE, (i + 1) * FRAME_SIZE);
    out.push({ t: ex.times[i], data: Number.isNaN(data[0]) ? null : data });
  }
  return out;
}

export class Store {
  /** Abre la base de datos; si el navegador no la permite, guarda solo en memoria. */
  static async open() {
    try {
      if (!('indexedDB' in window)) throw new Error('Sin IndexedDB');
      const db = await openDB();
      const store = new Store(db);
      navigator.storage?.persist?.().catch(() => {});
      return store;
    } catch (err) {
      console.warn('No se puede guardar en este navegador:', err);
      return new Store(null);
    }
  }

  constructor(db) {
    this.db = db;
    this.persistent = Boolean(db);
    this.mem = { phrases: new Map(), examples: new Map() };
  }

  async all(name) {
    if (!this.db) return [...this.mem[name].values()];
    return request(this.db.transaction(name).objectStore(name).getAll());
  }

  async put(name, ...values) {
    if (!this.db) {
      for (const v of values) this.mem[name].set(v.id, v);
      return;
    }
    const tx = this.db.transaction(name, 'readwrite');
    for (const v of values) tx.objectStore(name).put(v);
    await done(tx);
  }

  async phrases() {
    return (await this.all('phrases')).sort((a, b) => a.createdAt - b.createdAt);
  }

  async examples() {
    return (await this.all('examples')).sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Añade una frase; si ya existe una igual (sin contar mayúsculas ni tildes), devuelve esa. */
  async addPhrase(text) {
    const clean = normalizeText(text);
    if (!clean) throw new Error('La frase está vacía.');
    const existing = (await this.phrases()).find((p) => key(p.text) === key(clean));
    if (existing) return existing;
    const phrase = { id: uid(), text: clean, createdAt: Date.now() };
    await this.put('phrases', phrase);
    return phrase;
  }

  async renamePhrase(id, text) {
    const clean = normalizeText(text);
    if (!clean) throw new Error('La frase está vacía.');
    const phrases = await this.phrases();
    const phrase = phrases.find((p) => p.id === id);
    if (!phrase) return;
    if (phrases.some((p) => p.id !== id && key(p.text) === key(clean))) throw new Error('Ya hay otra frase con ese texto.');
    await this.put('phrases', { ...phrase, text: clean });
  }

  async addExample(example) {
    await this.put('examples', example);
    return example;
  }

  async deleteExample(id) {
    if (!this.db) {
      this.mem.examples.delete(id);
      return;
    }
    const tx = this.db.transaction('examples', 'readwrite');
    tx.objectStore('examples').delete(id);
    await done(tx);
  }

  async deletePhrase(id) {
    const examples = (await this.examples()).filter((e) => e.phraseId === id);
    if (!this.db) {
      this.mem.phrases.delete(id);
      for (const e of examples) this.mem.examples.delete(e.id);
      return;
    }
    const tx = this.db.transaction(['phrases', 'examples'], 'readwrite');
    tx.objectStore('phrases').delete(id);
    for (const e of examples) tx.objectStore('examples').delete(e.id);
    await done(tx);
  }

  async clear() {
    if (!this.db) {
      this.mem.phrases.clear();
      this.mem.examples.clear();
      return;
    }
    const tx = this.db.transaction(['phrases', 'examples'], 'readwrite');
    tx.objectStore('phrases').clear();
    tx.objectStore('examples').clear();
    await done(tx);
  }

  async exportJSON() {
    const [phrases, examples] = await Promise.all([this.phrases(), this.examples()]);
    return JSON.stringify({
      app: 'lector-de-labios',
      format: FORMAT,
      exportedAt: new Date().toISOString(),
      layout: { points: POINTS, blendshapes: BLENDSHAPES },
      phrases,
      examples: examples.map((e) => ({ ...e, times: toBase64(e.times), frames: toBase64(e.frames), rest: toBase64(e.rest) })),
    });
  }

  /** Añade las frases y ejemplos de una copia. Las frases repetidas se juntan. */
  async importJSON(text) {
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error('El archivo no es una copia de seguridad válida.');
    }
    if (data?.app !== 'lector-de-labios' || !Array.isArray(data.phrases) || !Array.isArray(data.examples)) {
      throw new Error('El archivo no es una copia de seguridad del Lector de labios.');
    }
    if (data.format > FORMAT) throw new Error('La copia es de una versión más nueva de la app. Recarga la página e inténtalo de nuevo.');
    const sameLayout = JSON.stringify(data.layout) === JSON.stringify({ points: POINTS, blendshapes: BLENDSHAPES });
    if (!sameLayout) throw new Error('La copia usa un formato de puntos distinto y no se puede importar.');

    const phrases = await this.phrases();
    const existingIds = new Set((await this.examples()).map((e) => e.id));
    const idMap = new Map();
    const newPhrases = [];
    for (const p of data.phrases) {
      const text = normalizeText(p.text);
      if (!text) continue;
      const match = phrases.find((q) => key(q.text) === key(text)) || newPhrases.find((q) => key(q.text) === key(text));
      if (match) idMap.set(p.id, match.id);
      else {
        const phrase = { id: uid(), text, createdAt: Number(p.createdAt) || Date.now() };
        newPhrases.push(phrase);
        idMap.set(p.id, phrase.id);
      }
    }
    const newExamples = [];
    for (const e of data.examples) {
      if (existingIds.has(e.id) || !idMap.has(e.phraseId)) continue;
      const ex = {
        ...e,
        phraseId: idMap.get(e.phraseId),
        times: fromBase64(e.times),
        frames: fromBase64(e.frames),
        rest: fromBase64(e.rest),
      };
      if (ex.frames.length !== ex.times.length * FRAME_SIZE || ex.rest.length !== FRAME_SIZE) continue;
      newExamples.push(ex);
    }
    if (newPhrases.length) await this.put('phrases', ...newPhrases);
    if (newExamples.length) await this.put('examples', ...newExamples);
    return { phrases: newPhrases.length, examples: newExamples.length };
  }
}
