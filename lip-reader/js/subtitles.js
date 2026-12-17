// Exporta una transcripción como subtítulos (.srt, .vtt) o como texto.
// Cada elemento es { start, end, text } con los tiempos en segundos.

function pad(n, width = 2) {
  return String(n).padStart(width, '0');
}

/** 75.5 -> "00:01:15,500" (separador "," para SRT y "." para VTT). */
export function timestamp(sec, sep = ',') {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)}${sep}${pad(ms % 1000, 3)}`;
}

/** 75.5 -> "1:15.5" (para mostrar en pantalla). */
export function shortTime(sec) {
  const tenths = Math.max(0, Math.round(sec * 10));
  const m = Math.floor(tenths / 600);
  const s = Math.floor((tenths % 600) / 10);
  return `${m}:${pad(s)}.${tenths % 10}`;
}

const clean = (items) => items
  .map((it) => ({ ...it, text: String(it.text ?? '').replace(/\s+/g, ' ').trim() }))
  .filter((it) => it.text && it.end > it.start)
  .sort((a, b) => a.start - b.start);

export function toSRT(items) {
  return clean(items)
    .map((it, i) => `${i + 1}\n${timestamp(it.start)} --> ${timestamp(it.end)}\n${it.text}\n`)
    .join('\n');
}

export function toVTT(items) {
  const body = clean(items)
    .map((it) => `${timestamp(it.start, '.')} --> ${timestamp(it.end, '.')}\n${it.text}\n`)
    .join('\n');
  return `WEBVTT\n\n${body}`;
}

export function toText(items) {
  return clean(items).map((it) => `[${shortTime(it.start)}] ${it.text}`).join('\n');
}
