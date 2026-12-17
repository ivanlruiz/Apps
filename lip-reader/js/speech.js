// Leer en voz alta lo reconocido, con las voces en español del dispositivo.

const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;

export const speechSupported = Boolean(synth && window.SpeechSynthesisUtterance);

/** Voces en español, primero las de la región del usuario. */
export function spanishVoices() {
  if (!speechSupported) return [];
  const region = (navigator.language || '').toLowerCase().startsWith('es') ? navigator.language.toLowerCase() : '';
  const score = (v) => {
    const lang = v.lang.toLowerCase().replace('_', '-');
    let s = 0;
    if (region && lang === region) s += 4;
    if (['es-419', 'es-us', 'es-mx', 'es-ar'].includes(lang)) s += 2;
    if (v.localService) s += 1;
    return -s;
  };
  return synth.getVoices()
    .filter((v) => /^es([-_]|$)/i.test(v.lang))
    .sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name));
}

/** Avisa cuando el navegador termina de cargar la lista de voces. */
export function onVoicesChanged(callback) {
  if (!speechSupported) return;
  synth.addEventListener?.('voiceschanged', callback);
}

export function speak(text, { voiceURI = '', rate = 1 } = {}) {
  if (!speechSupported || !text) return;
  const u = new SpeechSynthesisUtterance(text);
  const voices = spanishVoices();
  const voice = voices.find((v) => v.voiceURI === voiceURI) || voices[0];
  if (voice) u.voice = voice;
  u.lang = voice?.lang || 'es-ES';
  u.rate = rate;
  synth.cancel();
  synth.speak(u);
}

/** En iPhone la voz solo funciona si la primera vez se usa al tocar un botón. */
export function unlockSpeech() {
  if (!speechSupported || unlockSpeech.done) return;
  unlockSpeech.done = true;
  const u = new SpeechSynthesisUtterance(' ');
  u.volume = 0;
  synth.speak(u);
}
