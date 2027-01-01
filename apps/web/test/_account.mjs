import { registerHooks } from 'node:module';
import fs from 'node:fs';

import { page, settle } from './_dom.mjs';
import { web } from './_web.mjs';

let offline = false;
registerHooks({
  resolve(spec, ctx, next) {
    if (offline && /(^\.\/|\/account\/)settings\.js$/.test(spec)) throw new TypeError('Failed to fetch dynamically imported module');
    return next(spec, ctx);
  },
});

export const calls = { next: [], pressed: [] };
export const deferred = () => {
  const d = {};
  d.promise = new Promise((resolve, reject) => {
    d.answer = (body, status = 200, headers = {}) => resolve(Response.json(body, { status, headers }));
    d.fails = () => reject(new TypeError('offline'));
  });
  return d;
};
globalThis.fetch = async (input) => {
  const path = String(input).replace(/^https:\/\/terminus\.run/, '');
  if (path === '/api/me') return Response.json({ error: 'Sign in' }, { status: 401 });
  if (path.startsWith('/api/me/next')) return calls.next[calls.next.push(deferred()) - 1].promise;
  if (/^\/api\/me\/(signal|step)\b/.test(path)) return calls.pressed[calls.pressed.push(deferred()) - 1].promise;
  throw new Error(`unexpected fetch ${path}`);
};

export const GOLDEN = JSON.parse(fs.readFileSync(new URL('../../../fixtures/answers/class-bus.json', import.meta.url), 'utf8'));
export const answer = (title) => ({ ...GOLDEN, card: { ...GOLDEN.card, title } });

page({ html: '<div id="root"></div><div id="who"></div>' });
Object.defineProperty(document, 'readyState', { value: 'complete', configurable: true });
export const rejections = [];
process.on('unhandledRejection', (err) => rejections.push(err));
offline = true;
export const app = await web('account/app.js');
await settle(20);
offline = false;
export const { html, render } = await web('assets/ui.js');
export const { saves, toastText } = await web('account/profile.js');

export function draw(t, vnode) {
  const box = document.createElement('div');
  document.body.append(box);
  render(vnode, box);
  t.after(() => {
    render(null, box);
    box.remove();
  });
  return box;
}

export const big = (box) => box.querySelector('.big')?.textContent;
export const pressIn = (box, text) => [...box.querySelectorAll('button')].find((x) => x.textContent.includes(text)).click();
export const plain = (title) => ({ ...answer(title), card: { ...answer(title).card, journey: null, kind: 'bus' } });
export const WITH_ALL = {
  ...plain('Before the press'),
  card: {
    ...plain('Before the press').card,
    actions: [
      { id: 'skipped', label: 'Not going', trip: 'a' },
      { id: 'reset', label: 'Undo', trip: 'b' },
    ],
    step: { trip: 'a', earlier: null, later: 'b', earlierLabel: 'Earlier', laterLabel: 'Later', moved: false },
  },
};

export async function previewed(t, Part = app.Preview) {
  const now = Date.now;
  Date.now = () => Date.parse(GOLDEN.asOf);
  t.after(() => {
    Date.now = now;
    toastText.set(null);
  });
  const preview = draw(t, html`<${app.Preview} />`);
  await settle();
  calls.next.at(-1).answer(WITH_ALL);
  await settle();
  if (Part === app.Preview) return preview;
  const box = draw(t, html`<${Part} />`);
  box.querySelector('.peek-bar').click();
  await settle();
  return box;
}

export const LIST = GOLDEN.card.compare;
export const AT = LIST.rows.findIndex((r) => r.selected);
export const TAPPED = LIST.rows[AT + 1];
export const CHOSEN = {
  ...GOLDEN,
  card: { ...GOLDEN.card, compare: { ...LIST, chosen: TAPPED.to, rows: LIST.rows.map((r) => ({ ...r, selected: r === TAPPED })) } },
};
export const KEPT = { 'x-terminus-cached': '1' };

export async function comparing(t, Part = app.Preview) {
  const box = await previewed(t, Part);
  saves.set((n) => n + 1);
  await settle();
  calls.next.at(-1).answer(GOLDEN);
  await settle();
  box.querySelector('.compare button').click();
  await settle();
  const again = async (body, headers) => {
    saves.set((n) => n + 1);
    await settle();
    calls.next.at(-1).answer(body, 200, headers);
    await settle();
  };
  const rows = () => [...box.querySelectorAll('.bus-row')];
  return {
    box,
    again,
    tap: async () => {
      rows()
        .find((x) => x.textContent.includes(TAPPED.journey.bus.board))
        .click();
      await settle();
    },
    note: () => box.querySelector('.choice-note')?.textContent ?? null,
    saved: () => box.querySelector('.saved-times')?.textContent ?? null,
    isLocked: () => rows().every((x) => x.getAttribute('aria-disabled') === 'true'),
  };
}
