// Ayudas pequeñas para la interfaz.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** Crea un elemento: el('button', { class: 'btn', onclick }, 'Texto'). El texto nunca se interpreta como HTML. */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) continue;
    if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'class') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

let toastTimer = 0;
/** Mensaje breve abajo de la pantalla. */
export function toast(message, { error = false, ms = 3200 } = {}) {
  const box = $('#toast');
  box.textContent = message;
  box.classList.toggle('error', error);
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, ms);
}

/** Pregunta de sí o no, con un <dialog> propio. */
export function confirmDialog(message, { ok = 'Aceptar', cancel = 'Cancelar', danger = false } = {}) {
  return new Promise((resolve) => {
    const dlg = el('dialog', { class: 'sheet small' },
      el('p', {}, message),
      el('div', { class: 'row end' },
        el('button', { class: 'btn ghost', value: 'no' }, cancel),
        el('button', { class: `btn ${danger ? 'danger' : 'primary'}`, value: 'yes' }, ok)));
    dlg.addEventListener('click', (e) => {
      const v = e.target.closest('button')?.value;
      if (v) dlg.close(v);
    });
    dlg.addEventListener('close', () => {
      resolve(dlg.returnValue === 'yes');
      dlg.remove();
    });
    document.body.append(dlg);
    dlg.showModal();
  });
}

/** Pide un texto con un <dialog> propio. Devuelve null si se cancela. */
export function promptDialog(message, value = '', { ok = 'Guardar' } = {}) {
  return new Promise((resolve) => {
    const input = el('input', { type: 'text', value, maxlength: 80, autocomplete: 'off', enterkeyhint: 'done' });
    const form = el('form', { method: 'dialog' },
      el('label', { class: 'field' }, el('span', {}, message), input),
      el('div', { class: 'row end' },
        el('button', { class: 'btn ghost', value: 'no', type: 'submit', formnovalidate: true }, 'Cancelar'),
        el('button', { class: 'btn primary', value: 'yes', type: 'submit' }, ok)));
    const dlg = el('dialog', { class: 'sheet small' }, form);
    dlg.addEventListener('close', () => {
      resolve(dlg.returnValue === 'yes' ? input.value : null);
      dlg.remove();
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      dlg.close(e.submitter?.value || 'yes');
    });
    document.body.append(dlg);
    dlg.showModal();
    input.focus();
    input.select();
  });
}

/** Descarga un texto como archivo. */
export function downloadText(filename, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = el('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = el('textarea', { readonly: true, style: 'position:fixed;opacity:0' });
    area.value = text;
    document.body.append(area);
    area.select();
    const ok = document.execCommand?.('copy');
    area.remove();
    return Boolean(ok);
  }
}

export const percent = (x) => `${Math.round(x * 100)} %`;

/** Iconos SVG en línea (trazo, heredan el color del texto). */
const ICONS = {
  play: '<path d="M7 5v14l12-7z" fill="currentColor" stroke="none"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>',
  flip: '<path d="M4 7h11l-3-3M20 17H9l3 3"/>',
  speaker: '<path d="M4 10v4h4l5 4V6L8 10z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/>',
  mute: '<path d="M4 10v4h4l5 4V6L8 10z"/><path d="M17 10l4 4M21 10l-4 4"/>',
  rec: '<circle cx="12" cy="12" r="6" fill="currentColor" stroke="none"/>',
  trash: '<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
  check: '<path d="M5 12l4 4 10-10"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  loop: '<path d="M4 12a6 6 0 0 1 6-6h8l-3-3M20 12a6 6 0 0 1-6 6H6l3 3"/>',
  teach: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
  more: '<circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
};

export function icon(name) {
  const span = document.createElement('span');
  span.className = 'icon';
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ''}</svg>`;
  return span;
}
