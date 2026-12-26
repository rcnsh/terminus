import { reducedMotion } from './ui.js';

export const OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
export const IN_OUT = 'cubic-bezier(0.77, 0, 0.175, 1)';
export const DRAWER = 'cubic-bezier(0.32, 0.72, 0, 1)';

const offset = (x, y, scale) => `translate(${x}px, ${y}px) scale(${scale})`;
export const arriving = (x = 0, y = 0, scale = 1) => ({ opacity: [0, 1], transform: [offset(x, y, scale), 'none'] });
export const leaving = (x = 0, y = 0, scale = 1) => ({ opacity: [1, 0], transform: ['none', offset(x, y, scale)] });

export function move(el, frames, { lasts, starts = 0, curve = OUT, keeps = 'backwards', pseudo, at = null }) {
  if (!el?.animate || reducedMotion()) return null;
  const played = el.animate(frames, { duration: lasts, delay: starts, easing: curve, fill: keeps, pseudoElement: pseudo });
  if (at !== null) played.startTime = at;
  return played;
}

export const moveEach = (els, frames, { starts = 0, gap = 0, ...rest }) =>
  [...els].map((el, i) => move(el, frames, { ...rest, starts: starts + i * gap }));

export const whenStill = (played) => Promise.all(played.filter(Boolean).map((p) => p.finished.catch(() => {})));

export function ghostOf(el) {
  const ghost = el.cloneNode(true);
  const fields = (root) => root.querySelectorAll('input, select, textarea');
  const real = fields(el);
  fields(ghost).forEach((field, i) => {
    field.value = real[i].value;
    field.checked = real[i].checked;
  });
  for (const named of [ghost, ...ghost.querySelectorAll('[id]')]) named.removeAttribute('id');
  ghost.inert = true;
  ghost.setAttribute('aria-hidden', 'true');
  return ghost;
}
