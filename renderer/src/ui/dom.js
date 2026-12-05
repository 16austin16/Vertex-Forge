// Tiny DOM helpers shared by the UI and extensions.
export function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'html') n.innerHTML = v;
    else if (k === 'style') n.style.cssText = v;
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else if (k === 'value') n.value = v;
    else if (k === 'checked' || k === 'selected' || k === 'disabled') n[k] = !!v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
}

export const section = (title, ...children) => el('div', { class: 'vf-section' }, el('h4', {}, title), ...children);
export const row = (label, ...controls) => el('div', { class: 'vf-row' }, el('label', {}, label), ...controls);
/** A dialog button value that keeps the dialog open (e.g. nothing picked yet). */
export const KEEP_OPEN = Symbol('keep open');
export const btn = (label, onClick, kind = '') => el('button', { class: 'vf-btn ' + kind, onclick: onClick }, label);

/** Numeric input with drag-to-scrub on the field. */
export function numInput(value, onChange, step = 0.1) {
  const inp = el('input', { class: 'vf-input', value: fmtNum(value) });
  attachScrub(inp, step, onChange);
  inp.addEventListener('change', () => { const v = evalNum(inp.value); if (Number.isFinite(v)) onChange(v); });
  inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') inp.blur(); });
  return inp;
}

export function vec3Input(values, onChange, step = 0.1) {
  const wrap = el('div', { class: 'vf-vec' });
  const cur = values.slice();
  const inputs = ['x', 'y', 'z'].map((ax, i) => {
    const inp = el('input', { class: ax, value: fmtNum(values[i]) });
    const commit = (v) => { cur[i] = v; onChange(cur.slice()); };
    inp.addEventListener('change', () => { const v = evalNum(inp.value); if (Number.isFinite(v)) commit(v); });
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') inp.blur(); });
    attachScrub(inp, step, commit, () => cur[i]);
    wrap.append(inp);
    return inp;
  });
  return {
    el: wrap,
    set(v) { v.forEach((x, i) => { cur[i] = x; if (document.activeElement !== inputs[i]) inputs[i].value = fmtNum(x); }); },
  };
}

function attachScrub(inp, step, onChange, get = () => evalNum(inp.value)) {
  // Alt+drag horizontally on a field to scrub the value
  inp.addEventListener('pointerdown', (e) => {
    if (!e.altKey) return;
    e.preventDefault();
    const start = get(), x0 = e.clientX;
    const move = (ev) => { const v = start + Math.round((ev.clientX - x0) / 4) * step; inp.value = fmtNum(v); onChange(v); };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
}

export function fmtNum(v) { return Number.isFinite(v) ? String(Math.round(v * 10000) / 10000) : ''; }
/** Accepts numbers and simple arithmetic like "2*1.5" or "10/3". */
export function evalNum(s) {
  s = String(s).trim();
  if (/^[-+*/().\d\s eE]+$/.test(s)) { try { return Function('"use strict";return (' + s + ')')(); } catch { return NaN; } }
  return parseFloat(s);
}
