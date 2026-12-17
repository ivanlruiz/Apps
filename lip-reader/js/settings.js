// Pestaña «Ajustes»: voz, detección y copia de seguridad de los datos.

import { spanishVoices, onVoicesChanged, speak, speechSupported, unlockSpeech } from './speech.js';
import { $, el, toast, confirmDialog, downloadText } from './ui.js';

export function initSettings(app, { version }) {
  const speakChk = $('#set-speak');
  const voiceSel = $('#set-voice');
  const rate = $('#set-rate');
  const sens = $('#set-sens');
  const reps = $('#set-reps');
  const lips = $('#set-lips');
  const gpu = $('#set-gpu');

  $('#set-version').textContent = `Versión ${version}`;

  function renderVoices() {
    const voices = spanishVoices();
    voiceSel.replaceChildren(
      el('option', { value: '' }, 'Automática'),
      ...voices.map((v) => el('option', { value: v.voiceURI }, `${v.name} (${v.lang})`)),
    );
    voiceSel.value = voices.some((v) => v.voiceURI === app.settings.voice) ? app.settings.voice : '';
    const none = !speechSupported || !voices.length;
    $('#set-voice-none').hidden = !none;
  }

  function render() {
    const s = app.settings;
    speakChk.checked = s.speak;
    rate.value = s.rate;
    sens.value = s.sensitivity;
    reps.value = String(s.reps);
    lips.checked = s.lips;
    gpu.checked = s.gpu;
    renderVoices();
  }

  async function renderStorage() {
    const out = $('#set-storage');
    const n = app.examples.length;
    let text = `${app.phrases.length} frases y ${n} ejemplos guardados.`;
    try {
      const est = await navigator.storage?.estimate?.();
      if (est?.usage) text += ` Ocupan unos ${Math.max(0.1, est.usage / 1048576).toFixed(1).replace('.', ',')} MB.`;
      if (await navigator.storage?.persisted?.()) text += ' El navegador no los borrará solo.';
    } catch {
      // Sin datos de espacio.
    }
    out.textContent = text;
  }

  speakChk.addEventListener('change', () => {
    unlockSpeech();
    app.saveSettings({ speak: speakChk.checked });
  });
  voiceSel.addEventListener('change', () => app.saveSettings({ voice: voiceSel.value }));
  rate.addEventListener('change', () => app.saveSettings({ rate: Number(rate.value) }));
  sens.addEventListener('change', () => app.saveSettings({ sensitivity: Number(sens.value) }));
  reps.addEventListener('change', () => app.saveSettings({ reps: Number(reps.value) }));
  lips.addEventListener('change', () => app.saveSettings({ lips: lips.checked }));
  gpu.addEventListener('change', () => {
    app.saveSettings({ gpu: gpu.checked });
    toast('Recarga la página para aplicar el cambio.');
  });
  $('#set-test-voice').addEventListener('click', () => {
    unlockSpeech();
    speak(app.trained[0]?.text || 'Hola, así suena la voz.', app.settings);
  });

  $('#set-export').addEventListener('click', async () => {
    if (!app.phrases.length) {
      toast('Todavía no hay frases para guardar.');
      return;
    }
    const date = new Date();
    const stamp = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    downloadText(`lector-de-labios-${stamp}.json`, await app.store.exportJSON(), 'application/json');
  });

  $('#set-import').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const res = await app.store.importJSON(await file.text());
      await app.reload();
      toast(`Copia cargada: ${res.phrases} frases nuevas y ${res.examples} ejemplos.`);
    } catch (err) {
      toast(err.message, { error: true, ms: 6000 });
    }
  });

  $('#set-clear').addEventListener('click', async () => {
    const ok = await confirmDialog('¿Borrar todas las frases y sus ejemplos? No se puede deshacer. Si quieres conservarlos, guarda antes una copia.', { ok: 'Borrar todo', danger: true });
    if (!ok) return;
    await app.store.clear();
    await app.reload();
    toast('Se borraron todas las frases.');
  });

  onVoicesChanged(renderVoices);
  app.addEventListener('settings', render);
  app.addEventListener('data', renderStorage);
  render();

  return {
    show() {
      render();
      renderStorage();
    },
    hide() {},
  };
}
