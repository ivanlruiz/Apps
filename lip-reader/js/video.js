// Pestaña «Video»: busca los momentos en que alguien habla en un video, reconoce
// las frases enseñadas y ayuda a transcribir el resto a mano.

import { onEachFrame } from './camera.js';
import { MouthView, drawOverlay, toVideoPoint } from './mouthview.js';
import { featuresOf, buildSequence, F } from './features.js';
import { medianFrame } from './geometry.js';
import { segmentAll } from './segmenter.js';
import { exampleFromSegment } from './store.js';
import { checkSegment } from './train.js';
import { toSRT, toVTT, toText, shortTime } from './subtitles.js';
import { $, el, toast, icon, percent, downloadText, copyText } from './ui.js';

const MAX_SIDE = 960; // lado mayor con el que se analiza cada imagen (más es más lento)
const MARGIN = 300; // ms que se guardan alrededor de cada fragmento

const once = (target, type) => new Promise((resolve) => target.addEventListener(type, resolve, { once: true }));

export function initVideo(app) {
  const fileInput = $('#video-file');
  const nameEl = $('#video-name');
  const intro = $('#video-intro');
  const player = $('#player');
  const video = $('#video-el');
  const overlay = $('#video-overlay');
  const pickMsg = $('#video-pick-msg');
  const rateSel = $('#video-rate');
  const loopChk = $('#video-loop');
  const subsChk = $('#video-subs');
  const analyzeBtn = $('#video-analyze');
  const cancelBtn = $('#video-cancel');
  const pickBtn = $('#video-pick');
  const progress = $('#video-progress');
  const status = $('#video-status');
  const list = $('#segments');
  const datalist = $('#phrase-options');
  const exportBox = $('#video-export');
  const mouth = new MouthView($('#video-mouth'));
  const small = document.createElement('canvas');
  const smallCtx = small.getContext('2d');

  let st = fresh();
  let trackTimer = 0;
  app.debugVideo = () => st; // para las pruebas

  function fresh() {
    return {
      name: '',
      url: null,
      samples: [], // { t (ms), data, view, img }
      quiet: [],
      segments: [], // { start, end, rest, text, result, edited, taught }
      analyzed: false,
      job: null,
      multi: false,
      target: null,
      loopSeg: null,
      stopPlayback: null,
      trackUrl: null,
    };
  }

  // -------------------------------------------------------------------------
  // Abrir un video
  // -------------------------------------------------------------------------

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) load(file);
  });

  function load(file) {
    cancelAnalysis();
    stopPlayback();
    removeTrack();
    if (st.url) URL.revokeObjectURL(st.url);
    st = fresh();
    st.name = file.name.replace(/\.[^.]+$/, '') || 'video';
    st.url = URL.createObjectURL(file);
    video.src = st.url;
    video.load();
    video.playbackRate = Number(rateSel.value);
    nameEl.textContent = file.name;
    intro.hidden = true;
    player.hidden = false;
    list.replaceChildren();
    exportBox.hidden = true;
    pickBtn.hidden = true;
    progress.hidden = true;
    subsChk.checked = false;
    analyzeBtn.textContent = 'Analizar video';
    status.textContent = 'Toca «Analizar video» para buscar los momentos en que alguien habla.';
    mouth.reset();
    drawOverlay(overlay, video, null);
  }

  video.addEventListener('error', () => {
    if (!video.getAttribute('src')) return;
    status.textContent = 'Este navegador no puede abrir este video. Prueba con un .mp4 grabado con el celular.';
  });

  // -------------------------------------------------------------------------
  // Análisis
  // -------------------------------------------------------------------------

  function detectFrame(tracker, now, t) {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    let source = video;
    let k = 1;
    if (Math.max(vw, vh) > MAX_SIDE) {
      k = MAX_SIDE / Math.max(vw, vh);
      const w = Math.round(vw * k);
      const h = Math.round(vh * k);
      if (small.width !== w || small.height !== h) {
        small.width = w;
        small.height = h;
      }
      smallCtx.drawImage(video, 0, 0, w, h);
      source = small;
    }
    let det = null;
    try {
      det = tracker.detect(source, now);
    } catch (err) {
      console.error(err);
    }
    if (det?.faces > 1) st.multi = true;
    const frame = det?.frame;
    if (!frame) return { t, data: null, view: null, img: null };
    if (k !== 1) {
      for (let i = 0; i < frame.img.length; i += 1) frame.img[i] /= k;
      frame.view = { ...frame.view, cx: frame.view.cx / k, cy: frame.view.cy / k, w: frame.view.w / k };
    }
    return { t, data: frame.data, view: frame.view, img: frame.img };
  }

  async function analyze() {
    if (st.job) return;
    let tracker;
    try {
      tracker = await app.ensureTracker();
    } catch (err) {
      toast(err.message, { error: true });
      return;
    }
    if (video.readyState < 1) await once(video, 'loadedmetadata');
    if (!video.videoWidth) {
      toast('Este video no tiene imagen.', { error: true });
      return;
    }
    stopPlayback();
    removeTrack();
    subsChk.checked = false;

    const k = Math.min(1, MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
    await tracker.setNumFaces(3);
    tracker.setTarget(st.target ? { x: st.target.x * k, y: st.target.y * k } : null);
    st.samples = [];
    st.segments = [];
    st.analyzed = false;
    st.multi = false;
    list.replaceChildren();
    exportBox.hidden = true;

    const job = { cancelled: false, done: null };
    st.job = job;
    const finished = new Promise((resolve) => { job.done = resolve; });
    const onEnded = () => job.done();
    video.addEventListener('ended', onEnded);

    setBusy(true);
    const muted = video.muted;
    video.pause();
    video.muted = true;
    video.controls = false;
    video.currentTime = 0;
    await Promise.race([once(video, 'seeked'), new Promise((resolve) => { setTimeout(resolve, 2000); })]);

    let rate = 1;
    let windowStart = performance.now();
    let windowFrames = 0;
    let windowMedia = 0;
    let lastT = -1;
    video.playbackRate = rate;
    const stop = onEachFrame(video, (now, mediaTime) => {
      if (job.cancelled) return;
      const t = mediaTime * 1000;
      if (t <= lastT) return;
      lastT = t;
      const s = detectFrame(tracker, now, t);
      st.samples.push(s);
      drawOverlay(overlay, video, app.settings.lips ? s.img : null, { fit: 'contain' });
      mouth.draw(video, s.view, s.img, { lips: app.settings.lips });
      const fraction = video.duration ? mediaTime / video.duration : 0;
      progress.firstElementChild.style.width = `${Math.round(fraction * 100)}%`;
      status.textContent = `Analizando… ${Math.round(fraction * 100)} %${rate < 1 ? ` (a ${String(Math.round(rate * 100) / 100).replace('.', ',')}× para no saltarse imágenes)` : ''}`;
      // Si el dispositivo no llega a analizar unas 15 imágenes por segundo de
      // video, se reproduce más despacio; si le sobra, más rápido.
      windowFrames += 1;
      if (now - windowStart > 1200) {
        const span = mediaTime - windowMedia;
        const fps = span > 0 ? windowFrames / span : 30;
        if (fps < 15 && rate > 0.25) rate = Math.max(0.25, rate * 0.7);
        else if (fps > 24 && rate < 1) rate = Math.min(1, rate * 1.3);
        video.playbackRate = rate;
        windowStart = now;
        windowFrames = 0;
        windowMedia = mediaTime;
      }
    });
    try {
      await video.play();
      await finished;
    } catch (err) {
      if (!job.cancelled) toast(`No se pudo reproducir el video: ${err.message}`, { error: true });
    }
    stop();
    video.removeEventListener('ended', onEnded);
    video.pause();
    video.muted = muted;
    video.controls = true;
    video.playbackRate = Number(rateSel.value);
    st.job = null;
    setBusy(false);
    await tracker.setNumFaces(1).catch(() => {});

    if (job.cancelled) {
      status.textContent = 'Análisis cancelado.';
      st.samples = [];
      return;
    }
    finish();
  }

  function cancelAnalysis() {
    if (!st.job) return;
    st.job.cancelled = true;
    st.job.done?.();
  }

  function setBusy(busy) {
    analyzeBtn.hidden = busy;
    cancelBtn.hidden = !busy;
    pickBtn.hidden = busy || !st.multi;
    progress.hidden = !busy;
    progress.firstElementChild.style.width = '0%';
    fileInput.disabled = busy;
  }

  function finish() {
    const feats = st.samples.map((s) => ({ t: s.t, f: s.data ? featuresOf(s.data) : null }));
    const withFace = feats.filter((x) => x.f).length;
    if (!withFace) {
      status.textContent = 'No se encontró ninguna cara en el video. Tiene que verse la cara de frente y no muy pequeña.';
      return;
    }
    const { segments, quiet } = segmentAll(feats, { sensitivity: app.settings.sensitivity });
    st.quiet = quiet;
    st.segments = segments.map((s) => ({ ...s, rest: restFor(s), text: '', result: null, edited: false, taught: false }));
    st.analyzed = true;
    recognizeAll();
    renderSegments();
    pickBtn.hidden = !st.multi;
    analyzeBtn.textContent = 'Analizar de nuevo';
    const recognized = st.segments.filter((s) => s.result?.accepted).length;
    const coverage = Math.round((withFace / st.samples.length) * 100);
    let text = st.segments.length === 1 ? 'Se encontró 1 fragmento con habla' : `Se encontraron ${st.segments.length} fragmentos con habla`;
    text += app.trained.length >= 2 ? `; ${recognized} se reconocieron.` : '.';
    if (coverage < 70) text += ` La cara se vio en el ${coverage} % del video.`;
    if (!app.trained.length) text += ' Escribe lo que dice cada uno y toca «Enseñar» para que la app aprenda.';
    if (st.multi) text += ' Hay varias caras: con «Elegir persona» puedes cambiar a quién se lee.';
    status.textContent = text;
    if (!st.segments.length) status.textContent = 'No se encontraron momentos en que la boca se mueva. Prueba a subir la sensibilidad en Ajustes y analiza de nuevo.';
  }

  /** La boca en reposo de la persona cerca de un fragmento. */
  function restFor(seg) {
    const pick = (lo, hi) => {
      const out = [];
      st.samples.forEach((s, i) => {
        if (s.data && st.quiet[i] && s.t >= lo && s.t <= hi && (s.t < seg.start || s.t > seg.end)) out.push(s.data);
      });
      return out;
    };
    let frames = pick(seg.start - 2500, seg.end + 2500);
    if (frames.length < 3) frames = pick(seg.start - 8000, seg.end + 8000);
    if (frames.length < 3) frames = pick(-Infinity, Infinity);
    if (frames.length < 3) {
      // Nunca se quedó quieta: se usan los fotogramas con la boca más cerrada.
      const near = st.samples
        .filter((s) => s.data && s.t >= seg.start - 2500 && s.t <= seg.end + 2500)
        .map((s) => ({ data: s.data, area: featuresOf(s.data)[F.innerArea] }))
        .sort((a, b) => a.area - b.area);
      frames = near.slice(0, Math.max(3, Math.ceil(near.length * 0.1))).map((x) => x.data);
    }
    return medianFrame(frames.slice(0, 120));
  }

  function samplesOf(seg) {
    return st.samples
      .filter((s) => s.t >= seg.start - MARGIN && s.t <= seg.end + MARGIN)
      .map((s) => ({ t: s.t, data: s.data }));
  }

  function recognizeAll() {
    for (const seg of st.segments) {
      const seq = buildSequence(samplesOf(seg), seg.rest, seg.start, seg.end);
      seg.result = seq ? app.recognize(seq) : null;
      if (!seg.edited && !seg.taught) seg.text = seg.result?.accepted ? seg.result.phrase.text : '';
    }
  }

  // -------------------------------------------------------------------------
  // Lista de fragmentos
  // -------------------------------------------------------------------------

  function renderSegments() {
    list.replaceChildren(...st.segments.map((seg, i) => segmentRow(seg, i)));
    exportBox.hidden = !st.segments.length;
    if (subsChk.checked) updateTrack();
  }

  function segmentRow(seg, i) {
    const input = el('input', {
      type: 'text',
      class: 'seg-text',
      value: seg.text,
      placeholder: '¿Qué dice?',
      list: 'phrase-options',
      maxlength: 120,
      enterkeyhint: 'done',
      'aria-label': `Texto del fragmento ${i + 1}`,
    });
    input.addEventListener('input', () => {
      seg.text = input.value;
      seg.edited = true;
      updateTrack();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') input.blur();
    });
    const meta = el('div', { class: 'seg-meta' });
    if (seg.result) {
      if (seg.result.accepted) meta.append(el('span', { class: seg.result.p >= 0.6 ? 'badge' : 'badge warn' }, `reconocido · ${percent(seg.result.p)}`));
      else meta.append(el('span', { class: 'badge warn' }, 'sin reconocer'));
      if (!seg.taught && (!seg.result.accepted || seg.result.p < 0.6 || !seg.text)) {
        const options = [seg.result.phrase, ...seg.result.alternatives.map((a) => a.phrase)];
        for (const p of options.slice(0, 3)) {
          if (p.text === seg.text) continue;
          meta.append(el('button', {
            type: 'button',
            class: 'chip small',
            onclick: () => {
              input.value = p.text;
              seg.text = p.text;
              seg.edited = true;
              updateTrack();
            },
          }, `¿${p.text}?`));
        }
      }
    }
    meta.append(el('span', { class: 'hint' }, `${((seg.end - seg.start) / 1000).toFixed(1).replace('.', ',')} s`));
    const teachBtn = el('button', {
      type: 'button',
      class: `btn small${seg.taught ? ' done' : ''}${seg.result?.accepted && !seg.taught ? ' ghost' : ''}`,
      disabled: seg.taught,
      onclick: () => teach(seg, input),
    }, icon(seg.taught ? 'check' : 'teach'), seg.taught ? 'Enseñado' : 'Enseñar');
    return el('li', { class: `seg${st.loopSeg === seg ? ' active' : ''}`, dataset: { i } },
      el('button', { type: 'button', class: 'seg-time', 'aria-label': `Reproducir desde ${shortTime(seg.start / 1000)}`, onclick: () => playSegment(seg) },
        icon('play'), shortTime(seg.start / 1000)),
      el('div', { class: 'seg-body' }, input, meta),
      teachBtn);
  }

  async function teach(seg, input) {
    const text = input.value.trim();
    if (!text) {
      toast('Escribe primero qué dice este fragmento.');
      input.focus();
      return;
    }
    const segment = { start: seg.start, end: seg.end, samples: samplesOf(seg), rest: seg.rest };
    const problem = checkSegment(segment);
    if (problem) {
      toast(`Este fragmento no sirve como ejemplo: ${problem.charAt(0).toLowerCase()}${problem.slice(1)}`, { error: true });
      return;
    }
    try {
      const phrase = await app.store.addPhrase(text);
      await app.store.addExample(exampleFromSegment(segment, phrase.id, 'video'));
      seg.taught = true;
      seg.edited = true;
      seg.text = phrase.text;
      await app.reload();
      renderSegments();
      toast(`Aprendido «${phrase.text}». Toca «Volver a reconocer» para revisar los demás fragmentos.`);
    } catch (err) {
      toast(err.message, { error: true });
    }
  }

  // -------------------------------------------------------------------------
  // Reproducción con la boca ampliada
  // -------------------------------------------------------------------------

  function sampleAt(t) {
    const s = st.samples;
    if (!s.length) return null;
    let lo = 0;
    let hi = s.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (s[mid].t < t) lo = mid + 1;
      else hi = mid;
    }
    const best = lo > 0 && Math.abs(s[lo - 1].t - t) < Math.abs(s[lo].t - t) ? s[lo - 1] : s[lo];
    return Math.abs(best.t - t) < 250 ? best : null;
  }

  function drawAt(t, now = performance.now()) {
    let s = st.samples.length ? sampleAt(t) : null;
    if (!st.samples.length && app.tracker && video.videoWidth) {
      // Sin analizar todavía: se busca la cara en el momento.
      s = detectFrame(app.tracker, now, t);
    }
    drawOverlay(overlay, video, app.settings.lips ? s?.img : null, { fit: 'contain' });
    mouth.draw(video, s?.view ?? null, s?.img ?? null, { lips: app.settings.lips, smooth: !video.paused });
  }

  function startPlayback() {
    if (st.job) return;
    stopPlayback();
    st.stopPlayback = onEachFrame(video, (now, mediaTime) => {
      const t = mediaTime * 1000;
      drawAt(t, now);
      const seg = st.loopSeg;
      if (seg && t > seg.end + 250) {
        if (loopChk.checked) video.currentTime = Math.max(0, (seg.start - 250) / 1000);
        else {
          video.pause();
          setActive(null);
        }
      }
    });
  }

  function stopPlayback() {
    st.stopPlayback?.();
    st.stopPlayback = null;
  }

  function setActive(seg) {
    st.loopSeg = seg;
    const i = seg ? st.segments.indexOf(seg) : -1;
    for (const li of list.children) li.classList.toggle('active', Number(li.dataset.i) === i);
  }

  function playSegment(seg) {
    setActive(seg);
    video.playbackRate = Number(rateSel.value);
    video.currentTime = Math.max(0, (seg.start - 250) / 1000);
    video.play().catch(() => {});
  }

  video.addEventListener('play', startPlayback);
  video.addEventListener('pause', stopPlayback);
  video.addEventListener('seeked', () => {
    if (!st.job && video.paused) drawAt(video.currentTime * 1000);
    if (st.loopSeg && !st.job) {
      const t = video.currentTime * 1000;
      if (t < st.loopSeg.start - 1000 || t > st.loopSeg.end + 1000) setActive(null);
    }
  });
  video.addEventListener('loadeddata', () => drawAt(0));
  rateSel.addEventListener('change', () => { video.playbackRate = Number(rateSel.value); });

  // -------------------------------------------------------------------------
  // Elegir a quién se lee cuando hay varias caras
  // -------------------------------------------------------------------------

  pickBtn.addEventListener('click', () => {
    video.pause();
    pickMsg.hidden = false;
    overlay.classList.add('picking');
  });
  overlay.addEventListener('click', (e) => {
    if (!overlay.classList.contains('picking')) return;
    const r = overlay.getBoundingClientRect();
    st.target = toVideoPoint(video, e.clientX - r.left, e.clientY - r.top, { fit: 'contain' });
    overlay.classList.remove('picking');
    pickMsg.hidden = true;
    analyze();
  });

  // -------------------------------------------------------------------------
  // Subtítulos y exportar
  // -------------------------------------------------------------------------

  const items = () => st.segments.map((s) => ({ start: s.start / 1000, end: s.end / 1000, text: s.text }));
  const hasText = () => st.segments.some((s) => s.text.trim());

  function removeTrack() {
    for (const t of video.querySelectorAll('track')) t.remove();
    if (st.trackUrl) URL.revokeObjectURL(st.trackUrl);
    st.trackUrl = null;
  }

  function applyTrack() {
    removeTrack();
    if (!subsChk.checked) return;
    st.trackUrl = URL.createObjectURL(new Blob([toVTT(items())], { type: 'text/vtt' }));
    const track = el('track', { kind: 'subtitles', srclang: 'es', label: 'Español', src: st.trackUrl, default: true });
    video.append(track);
    track.track.mode = 'showing';
  }

  function updateTrack() {
    clearTimeout(trackTimer);
    if (subsChk.checked) trackTimer = setTimeout(applyTrack, 400);
  }

  subsChk.addEventListener('change', applyTrack);

  function requireText() {
    if (hasText()) return true;
    toast('Todavía no hay texto: escribe lo que dicen los fragmentos o enseña frases.');
    return false;
  }

  $('#video-srt').addEventListener('click', () => {
    if (requireText()) downloadText(`${st.name}.srt`, toSRT(items()), 'application/x-subrip');
  });
  $('#video-txt').addEventListener('click', () => {
    if (requireText()) downloadText(`${st.name}.txt`, toText(items()));
  });
  $('#video-copy').addEventListener('click', async () => {
    if (!requireText()) return;
    toast((await copyText(toText(items()))) ? 'Texto copiado.' : 'No se pudo copiar.');
  });
  $('#video-rerun').addEventListener('click', () => {
    if (!app.trained.length) {
      toast('Todavía no hay frases enseñadas.');
      return;
    }
    recognizeAll();
    renderSegments();
    toast('Fragmentos reconocidos de nuevo (los que editaste no se tocan).');
  });

  analyzeBtn.addEventListener('click', analyze);
  cancelBtn.addEventListener('click', cancelAnalysis);

  function renderOptions() {
    datalist.replaceChildren(...app.phrases.map((p) => el('option', { value: p.text })));
  }
  app.addEventListener('data', renderOptions);

  return {
    show() {
      renderOptions();
    },
    hide() {
      if (st.job) {
        cancelAnalysis();
        toast('Se canceló el análisis del video.');
      }
      video.pause();
      stopPlayback();
    },
  };
}
