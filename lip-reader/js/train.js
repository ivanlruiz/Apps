// Pestaña «Frases»: crear frases, grabar ejemplos y ver qué tan bien se distinguen.

import { CameraSession, cameraError } from './camera.js';
import { MouthView, drawLipShape } from './mouthview.js';
import { buildSequence } from './features.js';
import { exampleFromSegment, exampleSamples } from './store.js';
import { speak } from './speech.js';
import { $, el, toast, icon, confirmDialog, promptDialog, percent } from './ui.js';

const SUGGESTIONS = [
  'Sí', 'No', 'Hola', 'Gracias', 'Agua', 'Tengo sed', 'Tengo hambre', 'Tengo dolor',
  'Quiero ir al baño', 'Ayuda', 'Estoy bien', 'Tengo frío', 'Tengo calor', 'Te quiero',
];

/** Revisa que una frase grabada sirva como ejemplo. Devuelve el motivo si no sirve. */
export function checkSegment(seg) {
  const seq = buildSequence(seg.samples, seg.rest, seg.start, seg.end);
  if (!seq) return 'No se vio la cara. Repítelo mirando a la cámara.';
  if (seq.maxGap > 400) return 'Se perdió la cara un momento. Repítelo mirando a la cámara.';
  if (seg.end - seg.start > 7000) return 'Fue demasiado largo. Haz una pausa con la boca cerrada entre repeticiones.';
  return null;
}

export function initTrain(app) {
  const list = $('#phrase-list');
  const empty = $('#phrases-empty');
  const suggestions = $('#suggestions');
  const input = $('#new-phrase');

  // -------------------------------------------------------------------------
  // Precisión estimada
  // -------------------------------------------------------------------------

  function renderStats() {
    const num = $('#stats-num');
    const detail = $('#stats-detail');
    const conf = $('#confusions');
    conf.replaceChildren();
    const trained = app.trained;
    const enough = trained.filter((p) => app.examplesOf(p.id).length >= 2);
    $('#stats').classList.remove('good', 'ok', 'bad');
    if (trained.length < 2 || !enough.length) {
      num.textContent = '—';
      detail.textContent = trained.length < 2
        ? 'Graba ejemplos de al menos dos frases para empezar a reconocer.'
        : 'Graba al menos dos ejemplos de cada frase para estimar la precisión.';
      return;
    }
    if (app.evaluating || !app.stats) {
      num.textContent = '…';
      detail.textContent = 'Calculando…';
      return;
    }
    const { accuracy, evaluated, confusions } = app.stats;
    num.textContent = accuracy === null ? '—' : percent(accuracy);
    $('#stats').classList.add(accuracy >= 0.85 ? 'good' : accuracy >= 0.6 ? 'ok' : 'bad');
    detail.textContent = `Reconociendo cada uno de tus ${evaluated} ejemplos con los demás, en ${trained.length} frases.`;
    for (const c of confusions.slice(0, 3)) {
      const a = app.phrase(c.actual)?.text;
      const b = app.phrase(c.predicted)?.text;
      if (a && b) conf.append(el('li', {}, `«${a}» se confunde con «${b}»${c.count > 1 ? ` (${c.count} veces)` : ''}. Graba más ejemplos o cambia una de las dos.`));
    }
  }

  // -------------------------------------------------------------------------
  // Lista de frases
  // -------------------------------------------------------------------------

  function dots(count, target) {
    const box = el('span', { class: 'dots small', 'aria-hidden': 'true' });
    for (let i = 0; i < Math.max(target, count); i += 1) box.append(el('span', { class: i < count ? 'on' : '' }));
    return box;
  }

  function renderList() {
    list.replaceChildren();
    const target = app.settings.reps;
    for (const p of app.phrases) {
      const count = app.examplesOf(p.id).length;
      const per = app.stats?.perPhrase.get(p.id);
      const menu = el('details', { class: 'menu' },
        el('summary', { class: 'btn round ghost', 'aria-label': `Más opciones para «${p.text}»` }, icon('more')),
        el('div', { class: 'menu-items' },
          el('button', { type: 'button', onclick: () => speak(p.text, app.settings) }, 'Escuchar'),
          el('button', { type: 'button', onclick: () => rename(p) }, 'Cambiar el texto'),
          el('button', { type: 'button', disabled: !count, onclick: () => showExamples(p) }, 'Ver ejemplos'),
          el('button', { type: 'button', class: 'danger', onclick: () => remove(p) }, 'Borrar la frase')));
      list.append(el('li', { class: `phrase${count ? '' : ' new'}` },
        el('div', { class: 'phrase-main' },
          el('span', { class: 'phrase-text' }, p.text),
          el('span', { class: 'phrase-meta' },
            dots(count, target),
            el('span', {}, count === 1 ? '1 ejemplo' : `${count} ejemplos`),
            per && per.total ? el('span', { class: per.correct === per.total ? 'ok' : 'warn' }, `acierta ${per.correct} de ${per.total}`) : null)),
        el('button', { type: 'button', class: `btn ${count >= target ? '' : 'rec'}`, onclick: () => openRecorder(p) },
          icon('rec'), count ? 'Grabar más' : 'Grabar'),
        menu));
    }
    empty.hidden = app.phrases.length > 0;

    const have = new Set(app.phrases.map((p) => p.text.toLocaleLowerCase('es')));
    const chips = SUGGESTIONS
      .filter((s) => !have.has(s.toLocaleLowerCase('es')))
      .map((s) => el('button', { type: 'button', class: 'chip', onclick: () => add(s) }, `+ ${s}`));
    const wasOpen = suggestions.querySelector('details')?.open;
    if (app.phrases.length < 3 || !chips.length) suggestions.replaceChildren(...chips);
    else {
      suggestions.replaceChildren(el('details', { class: 'suggest-more', open: Boolean(wasOpen) },
        el('summary', {}, 'Más sugerencias'),
        el('div', { class: 'chips' }, chips)));
    }
    renderStats();
  }

  // Cerrar los menús al tocar fuera.
  document.addEventListener('click', (e) => {
    for (const d of list.querySelectorAll('details[open]')) if (!d.contains(e.target)) d.open = false;
  });

  async function add(text) {
    try {
      const phrase = await app.store.addPhrase(text);
      await app.reload();
      toast(`Agregada: «${phrase.text}». Ahora toca Grabar.`);
    } catch (err) {
      toast(err.message, { error: true });
    }
  }

  async function rename(p) {
    const text = await promptDialog('Nuevo texto de la frase', p.text);
    if (text === null) return;
    try {
      await app.store.renamePhrase(p.id, text);
      await app.reload();
    } catch (err) {
      toast(err.message, { error: true });
    }
  }

  async function remove(p) {
    const n = app.examplesOf(p.id).length;
    const ok = await confirmDialog(`¿Borrar «${p.text}»${n ? ` y sus ${n} ejemplos` : ''}?`, { ok: 'Borrar', danger: true });
    if (!ok) return;
    await app.store.deletePhrase(p.id);
    await app.reload();
  }

  $('#add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) {
      input.focus();
      return;
    }
    input.value = '';
    await add(text);
  });

  // -------------------------------------------------------------------------
  // Ver ejemplos
  // -------------------------------------------------------------------------

  const exDlg = $('#examples-dlg');
  let exAnim = 0;
  $('#ex-close').append(icon('close'));
  $('#ex-close').addEventListener('click', () => exDlg.close());
  exDlg.addEventListener('close', () => cancelAnimationFrame(exAnim));

  function showExamples(p) {
    $('#ex-phrase').textContent = p.text;
    const ul = $('#ex-list');
    ul.replaceChildren();
    const items = [];
    for (const ex of app.examplesOf(p.id)) {
      const canvas = el('canvas', { class: 'lip-shape' });
      const samples = exampleSamples(ex).filter((s) => s.data && s.t >= -100 && s.t <= ex.duration + 100);
      items.push({ canvas, samples });
      ul.append(el('li', {},
        canvas,
        el('span', { class: 'hint' }, `${(ex.duration / 1000).toFixed(1).replace('.', ',')} s · ${ex.source === 'video' ? 'de un video' : 'cámara'}`),
        el('button', {
          type: 'button',
          class: 'btn round ghost',
          'aria-label': 'Borrar este ejemplo',
          onclick: async (e) => {
            await app.store.deleteExample(ex.id);
            e.currentTarget.closest('li').remove();
            await app.reload();
            if (!app.examplesOf(p.id).length) exDlg.close();
          },
        }, icon('trash'))));
    }
    exDlg.showModal();
    const start = performance.now();
    const step = (now) => {
      for (const { canvas, samples } of items) {
        if (!samples.length) continue;
        const dur = samples.at(-1).t - samples[0].t + 600;
        const t = samples[0].t + ((now - start) % dur);
        let s = samples[0];
        for (const x of samples) if (x.t <= t) s = x;
        drawLipShape(canvas, s.data);
      }
      exAnim = requestAnimationFrame(step);
    };
    exAnim = requestAnimationFrame(step);
  }

  // -------------------------------------------------------------------------
  // Grabadora de ejemplos
  // -------------------------------------------------------------------------

  const dlg = $('#recorder');
  const msg = $('#rec-msg');
  const hint = $('#rec-hint');
  const meter = $('#rec-meter');
  const dotsBox = $('#rec-dots');
  const undoBtn = $('#rec-undo');
  const holdBtn = $('#rec-hold');
  const flash = $('#rec-flash');
  const mouth = new MouthView($('#rec-mouth'));
  let session = null;
  let phrase = null;
  let recorded = [];
  let opening = false;

  $('#rec-close').append(icon('close'));
  $('#rec-flip').append(icon('flip'));

  function renderDots() {
    const target = app.settings.reps;
    dotsBox.replaceChildren(dots(recorded.length, target), el('span', {},
      recorded.length >= target
        ? `¡Listo! ${recorded.length} ejemplos nuevos. Puedes seguir o tocar Listo.`
        : `Ejemplo ${recorded.length + 1} de ${target}`));
    undoBtn.disabled = !recorded.length;
  }

  function setHint(info) {
    meter.style.width = `${Math.round(info.level * 100)}%`;
    meter.parentElement.classList.toggle('active', info.speaking);
    if (!info.face) hint.textContent = 'No veo ninguna cara.';
    else if (info.eyePx < 55) hint.textContent = 'Acércate un poco a la cámara.';
    else if (Math.abs(info.pose.yaw) > 28 || Math.abs(info.pose.pitch) > 28) hint.textContent = 'Mira de frente a la cámara.';
    else if (info.speaking) hint.textContent = 'Grabando…';
    else hint.textContent = 'Te veo bien. Di la frase.';
    msg.hidden = info.face;
    if (!info.face) msg.textContent = 'Pon la cara delante de la cámara.';
  }

  async function onSegment(seg) {
    const problem = checkSegment(seg);
    if (problem) {
      toast(problem, { error: true });
      return;
    }
    const ex = exampleFromSegment(seg, phrase.id, 'camera');
    try {
      await app.store.addExample(ex);
    } catch (err) {
      toast(`No se pudo guardar: ${err.message}`, { error: true });
      return;
    }
    recorded.push(ex.id);
    renderDots();
    flash.classList.remove('go');
    void flash.offsetWidth;
    flash.classList.add('go');
    navigator.vibrate?.(40);
  }

  async function openRecorder(p) {
    if (opening) return;
    opening = true;
    phrase = p;
    recorded = [];
    $('#rec-phrase').textContent = p.text;
    $('#rec-instructions').textContent = `Di «${p.text}» moviendo bien los labios (no hace falta voz) y después cierra la boca un segundo. Repite.`;
    msg.hidden = false;
    msg.textContent = 'Abriendo la cámara…';
    hint.textContent = '';
    renderDots();
    dlg.showModal();
    try {
      const tracker = await app.ensureTracker();
      if (!dlg.open) return;
      session = new CameraSession({
        tracker,
        video: $('#rec-video'),
        overlay: $('#rec-overlay'),
        stage: $('#rec-stage'),
        mouth,
        sensitivity: app.settings.sensitivity,
        onFrame: setHint,
        onSegment,
        onCancel: () => { hint.textContent = 'Demasiado corto. Dilo otra vez.'; },
      });
      session.lips = app.settings.lips;
      await session.start('user');
      if (!dlg.open) session.stop();
    } catch (err) {
      msg.hidden = false;
      msg.textContent = err.name ? cameraError(err) : err.message;
    } finally {
      opening = false;
    }
  }

  async function closeRecorder() {
    session?.stop();
    session = null;
    const saved = recorded.length;
    recorded = [];
    // Primero se actualiza la lista, para que al cerrar ya muestre los ejemplos nuevos.
    if (saved) await app.reload();
    if (dlg.open) dlg.close();
    if (saved) toast(`Guardados ${saved} ejemplos de «${phrase.text}».`);
  }

  $('#rec-close').addEventListener('click', closeRecorder);
  $('#rec-done').addEventListener('click', closeRecorder);
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    closeRecorder();
  });
  $('#rec-flip').addEventListener('click', async () => {
    try {
      await session?.switchCamera();
    } catch (err) {
      toast(cameraError(err), { error: true });
    }
  });
  undoBtn.addEventListener('click', async () => {
    const id = recorded.pop();
    if (!id) return;
    await app.store.deleteExample(id);
    renderDots();
    toast('Borrado el último ejemplo.');
  });

  // Grabación manual mientras se mantiene pulsado.
  const release = () => {
    if (!holdBtn.classList.contains('pressed')) return;
    holdBtn.classList.remove('pressed');
    session?.endManual();
  };
  holdBtn.addEventListener('pointerdown', (e) => {
    if (!session?.running) return;
    e.preventDefault();
    holdBtn.setPointerCapture?.(e.pointerId);
    holdBtn.classList.add('pressed');
    session.beginManual();
  });
  holdBtn.addEventListener('pointerup', release);
  holdBtn.addEventListener('pointercancel', release);
  holdBtn.addEventListener('contextmenu', (e) => e.preventDefault());
  holdBtn.addEventListener('keydown', (e) => {
    if ((e.key === ' ' || e.key === 'Enter') && !e.repeat && session?.running && !holdBtn.classList.contains('pressed')) {
      e.preventDefault();
      holdBtn.classList.add('pressed');
      session.beginManual();
    }
  });
  holdBtn.addEventListener('keyup', (e) => {
    if (e.key === ' ' || e.key === 'Enter') release();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && dlg.open) closeRecorder();
  });

  app.addEventListener('data', renderList);
  app.addEventListener('stats', renderList);
  app.addEventListener('settings', () => session?.setSensitivity(app.settings.sensitivity));

  return {
    show: renderList,
    hide() {},
    openRecorder,
  };
}
