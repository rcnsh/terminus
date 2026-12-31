import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { $, CARD, DAY, NINE, cardText, openApp, setNow } from './_app.mjs';
import { settle } from './_dom.mjs';
import { refreshed } from './_world.mjs';

const ORDERS = JSON.parse(fs.readFileSync(new URL('../../../fixtures/card-orders.json', import.meta.url), 'utf8'));
const LIST = CARD.card.compare;
const FIRST = LIST.rows.findIndex((r) => r.selected);
const TAPPED = LIST.rows[FIRST + 1];
const cardOf = (name, isChosen) => {
  const compare = { ...LIST, chosen: TAPPED.to, rows: LIST.rows.map((r) => ({ ...r, selected: r === TAPPED })) };
  const card = isChosen ? { ...CARD, card: { ...CARD.card, compare } } : CARD;
  return JSON.parse(JSON.stringify(card).replaceAll('GEA1000', `[${name}]`));
};
const rows = () => [...document.querySelectorAll('.app-card .bus-row')];
const press = async (el) => {
  el.click();
  await settle(20);
};
const choiceNow = () => {
  const [bus] = rows().filter((r) => r.getAttribute('aria-pressed') === 'true');
  const isTapped = bus.textContent.includes(TAPPED.journey.bus.board);
  const note = $('.app-card .choice-note')?.textContent ?? '';
  const text = $('.app-card .buses')?.textContent ?? '';
  if (text.includes('Saving…')) return 'saving';
  if (text.includes('Checking…')) return 'checking';
  if (note.startsWith("Couldn't change")) return 'failed';
  if (note.startsWith('Not confirmed')) return 'unsure';
  if (note) return 'refused';
  return isTapped && !isOpen() ? null : 'saved';
};
const isOpen = () => rows().every((r) => r.getAttribute('aria-disabled') !== 'true');

const listsEnd = async (app, isLost) => {
  for (const one of app.day()) if (!one.done) await (isLost ? one.fails() : one.answer(DAY));
};

export function takesCardsInOrder(part, parts) {
  test.afterEach(() => setNow(NINE));

  for (const order of ORDERS.filter((_, i) => i % parts === part))
    test(`cards in order: ${order.map((x) => x.split(':')[0]).join(', ')}`, async () => {
      const app = await openApp();
      await app.day()[0].answer(DAY);
      await app.next()[0].answer(cardOf('first', false));
      await press($('.app-card .compare button'));
      const out = {};
      const asks = {
        save: () => press(rows().find((r) => r.textContent.includes(TAPPED.journey.bus.board))),
        button: () => press($('#tab-now .remove-today')),
        refresh: refreshed,
        newer: refreshed,
      };
      const outNow = (name) =>
        ({ save: app.asked.filter((x) => x.path === '/api/me/step'), button: app.signals() })[name]?.at(-1) ?? app.next().at(-1);
      for (const line of order) {
        const [event, then] = line.split(': ');
        const [name, how] = event.split(' ');
        if (how === 'asked') {
          await asks[name]();
          out[name] = outNow(name);
          continue;
        }
        const one = name === 'again' ? app.next().at(-1) : out[name];
        assert.equal(one.done, false, `${name} is on its way`);
        if (how === 'chosen' || how === 'old') await one.answer(cardOf(name, how === 'chosen'));
        else if (how === 'refused') await one.answer({ error: 'That bus has gone' }, { status: 409 });
        else await one.fails();
        if (how === 'lost') out.check = app.next().at(-1);
        if (['refresh', 'newer', 'again'].includes(name)) await listsEnd(app, how === 'fails');
        const [shown, choice, lock] = then.split(', ');
        assert.deepEqual(
          [/\[(\w+)\]/.exec(cardText())?.[1], choiceNow() ?? choice, isOpen() ? 'open' : 'shut'],
          [shown, choice, lock],
          line,
        );
      }
    });
}
