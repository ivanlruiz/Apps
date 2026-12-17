// Pestaña «En vivo»: lee los labios con la cámara y dice en voz alta la frase.

import { CameraSession, cameraError } from './camera.js';
import { MouthView } from './mouthview.js';
import { buildSequence } from './features.js';
import { exampleFromSegment } from './store.js';
import { checkSegment } from './train.js';
import { speak, unlockSpeech } from './speech.js';
import { $, el, toast, icon, percent, promptDialog } from './ui.js';

const MAX_HISTORY = 50;

export function initLive(app) {
  const video = $('#live-video');
  const stage = $('#live-stage');
  const msg = $('#live-msg');
  const hint = $('#live-hint');
  const meter = $('#live-meter');
  const startBtn = $('#live-start');
  const flipBtn = $('#live-flip');
  const voiceBtn = $('#live-voice');
  const text = $('#live-text');
  const sub = $('#live-sub');
  const alts = $('#live-alts');
  const fixBtn = $('#live-fix');
  const historyList = $('#live-history');
  const mouth = new MouthView($('#live-mouth'));

  let session = null;
  let starting = false;
  let last = null; // última frase leída: { seg, result, item }
  const history = [];

  flipBtn.append(icon('flip'));

  function renderVoice() {
    voiceBtn.replaceChildren(icon(app.settings.speak ? 'speaker' : 'mute'));
    voiceBtn.setAttribute('aria-pressed', String(app.settings.speak));
  }

  function renderEmpty() {
    $('#live-empty').hidden = app.trained.length > 0;
  }

  function setRunning(running) {
    startBtn.replaceChildren(icon(running ? 'stop' : 'play'), running ? 'Parar' : 'Empezar');
    startBtn.classList.toggle('primary', !running);
    stage.classList.toggle('on', running);
    if (!running) {
      meter.style.width = '0%';
      meter.parentElement.classList.remove('active');
      hint.textContent = 'La cámara está apagada.';
      msg.hidden = false;
      msg.innerHTML = 'Toca <strong>Empezar</strong> para leer los labios con la cámara.';
    }
  }

  function onFrame(info) {
    meter.style.width = `${Math.round(info.level * 100)}%`;
    meter.parentElement.classList.toggle('active', info.speaking);
    if (!info.face) hint.textContent = 'No veo ninguna cara.';
    else if (info.eyePx < 45) hint.textContent = 'La cara está lejos: acércate o acerca la cámara.';
    else if (Math.abs(info.pose.yaw) > 30 || Math.abs(info.pose.pitch) > 30) hint.textContent = 'La cara está de lado: mejor de frente.';
    else if (info.speaking) hint.textContent = 'Leyendo…';
    else hint.textContent = app.trained.length ? 'Listo. Habla moviendo bien los labios.' : 'Te veo, pero aún no hay frases enseñadas.';
    msg.hidden = info.face;
    if (!info.face) msg.textContent = 'Pon la cara delante de la cámara.';
  }

  function showResult(result, seg) {
    alts.replaceChildren();
    fixBtn.hidden = false;
    const item = { time: new Date(), seg, result, text: null, corrected: false };
    if (!result) {
      text.textContent = '¿?';
      text.classList.add('unsure');
      sub.textContent = app.trained.length < 2 ? 'Enseña al menos dos frases para reconocer.' : 'No pude leerlo.';
    } else if (result.accepted) {
      item.text = result.phrase.text;
      text.textContent = result.phrase.text;
      text.classList.toggle('unsure', result.p < 0.5);
      sub.textContent = `Seguridad: ${percent(result.p)}`;
      if (app.settings.speak) speak(result.phrase.text, app.settings);
    } else {
      text.textContent = 'No lo entendí';
      text.classList.add('unsure');
      sub.textContent = '¿Quizás alguna de estas?';
    }
    if (result && (!result.accepted || result.p < 0.6)) {
      const options = result.accepted ? result.alternatives : [{ phrase: result.phrase, p: result.p }, ...result.alternatives];
      for (const o of options.slice(0, 3)) {
        alts.append(el('button', {
          type: 'button',
          class: 'chip',
          onclick: () => choose(item, o.phrase),
        }, o.phrase.text));
      }
    }
    last = item;
    history.unshift(item);
    history.length = Math.min(history.length, MAX_HISTORY);
    renderHistory();
  }

  /** El usuario elige la frase correcta: se muestra, se dice y se aprende de ella. */
  async function choose(item, phrase) {
    item.text = phrase.text;
    item.corrected = true;
    if (item === last) {
      text.textContent = phrase.text;
      text.classList.remove('unsure');
      sub.textContent = 'Corregido. Aprendí de este ejemplo.';
      alts.replaceChildren();
    }
    if (app.settings.speak) speak(phrase.text, app.settings);
    renderHistory();
    if (checkSegment(item.seg)) return;
    await app.store.addExample(exampleFromSegment(item.seg, phrase.id, 'camera'));
    await app.reload();
  }

  async function fix(item) {
    const dlg = el('dialog', { class: 'sheet small' });
    const pick = (phrase) => { dlg.close(); choose(item, phrase); };
    dlg.append(
      el('p', {}, '¿Qué dijiste? Elige la frase y la app aprenderá de este ejemplo.'),
      el('div', { class: 'chips' },
        app.phrases.map((p) => el('button', { type: 'button', class: 'chip', onclick: () => pick(p) }, p.text)),
        el('button', {
          type: 'button',
          class: 'chip new',
          onclick: async () => {
            dlg.close();
            const t = await promptDialog('Escribe la frase', '', { ok: 'Aprender' });
            if (!t?.trim()) return;
            const phrase = await app.store.addPhrase(t);
            await app.reload();
            choose(item, phrase);
          },
        }, '+ Otra frase')),
      el('div', { class: 'row end' }, el('button', { type: 'button', class: 'btn ghost', onclick: () => dlg.close() }, 'Cancelar')));
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  }

  function renderHistory() {
    historyList.replaceChildren();
    $('#live-history-head').hidden = !history.length;
    for (const item of history) {
      const label = item.text ?? '¿?';
      historyList.append(el('li', { class: item.text ? '' : 'unsure' },
        el('time', {}, item.time.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', second: '2-digit' })),
        el('span', { class: 'h-text' }, label, item.corrected ? el('span', { class: 'tag' }, 'corregido') : null),
        item.text ? el('button', { type: 'button', class: 'btn round ghost', 'aria-label': `Decir «${label}»`, onclick: () => speak(item.text, app.settings) }, icon('speaker')) : null,
        el('button', { type: 'button', class: 'btn round ghost', 'aria-label': 'Corregir', onclick: () => fix(item) }, icon('edit'))));
    }
  }

  function onSegment(seg) {
    const seq = buildSequence(seg.samples, seg.rest, seg.start, seg.end);
    showResult(seq ? app.recognize(seq) : null, seg);
  }

  async function start() {
    if (starting) return;
    starting = true;
    unlockSpeech();
    startBtn.disabled = true;
    msg.hidden = false;
    msg.textContent = 'Abriendo la cámara…';
    try {
      const tracker = await app.ensureTracker();
      session ??= new CameraSession({
        tracker,
        video,
        overlay: $('#live-overlay'),
        stage,
        mouth,
        onFrame,
        onStart: () => {},
        onSegment,
        onCancel: () => {},
      });
      session.lips = app.settings.lips;
      session.setSensitivity(app.settings.sensitivity);
      await session.start(app.settings.facing);
      setRunning(true);
    } catch (err) {
      session?.stop();
      setRunning(false);
      msg.hidden = false;
      msg.textContent = err.name ? cameraError(err) : err.message;
    } finally {
      startBtn.disabled = false;
      starting = false;
    }
  }

  function stop() {
    session?.stop();
    setRunning(false);
  }

  startBtn.addEventListener('click', () => (session?.running ? stop() : start()));
  flipBtn.addEventListener('click', async () => {
    const facing = app.settings.facing === 'user' ? 'environment' : 'user';
    app.saveSettings({ facing });
    if (!session?.running) {
      toast(facing === 'user' ? 'Se usará la cámara delantera.' : 'Se usará la cámara trasera.');
      return;
    }
    try {
      await session.start(facing);
    } catch (err) {
      toast(cameraError(err), { error: true });
      stop();
    }
  });
  voiceBtn.addEventListener('click', () => {
    unlockSpeech();
    app.saveSettings({ speak: !app.settings.speak });
  });
  fixBtn.addEventListener('click', () => last && fix(last));
  $('#live-clear').addEventListener('click', () => {
    history.length = 0;
    renderHistory();
  });

  app.addEventListener('data', renderEmpty);
  app.addEventListener('settings', () => {
    renderVoice();
    if (session) {
      session.lips = app.settings.lips;
      session.setSensitivity(app.settings.sensitivity);
    }
  });
  renderVoice();
  setRunning(false);

  return {
    show: renderEmpty,
    hide: stop,
  };
}
