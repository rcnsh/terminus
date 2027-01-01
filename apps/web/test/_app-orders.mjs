import test from 'node:test';
import assert from 'node:assert/strict';
import { $, CARD, DAY, NINE, openApp, setNow } from './_app.mjs';
import { settle } from './_dom.mjs';
import { ORDERS, compared, faultsIn, keptBefore, nameOf, notices, readFrom, timedOrders } from './_orders.mjs';
import { refreshed } from './_world.mjs';

const press = async (el) => {
  el?.click();
  await settle(20);
};

const FAVOURITE = { ...CARD, card: { ...CARD.card, tripId: null, compare: { ...CARD.card.compare, trip: 'place:home' } } };

export function takesCardsInOrder(part, parts) {
  test.afterEach(() => setNow(NINE));

  const played = [...ORDERS.map((order) => ({ order, chip: 0 })), ...timedOrders.map((order) => ({ order, chip: 1 }))];
  for (const { order, chip } of played.filter((_, i) => i % parts === part))
    test(`cards in order${chip ? ' for a favourite' : ''}: ${nameOf(order)}`, async (t) => {
      const app = await openApp();
      const { toastText } = await app.load('account/profile.js');
      const heard = notices(toastText);
      t.after(heard.stop);
      await app.day()[0].answer(DAY);
      const card = chip ? FAVOURITE : CARD;
      if (chip) {
        await app.next()[0].answer(CARD);
        await press(document.querySelectorAll('.app-chips button')[chip]);
      }
      await app
        .next()
        .at(-1)
        .answer(compared(card, 'first', 'old'));
      await press($('.app-card .compare button'));
      const steps = () => app.asked.filter((x) => x.path === '/api/me/step');
      const first = app.next().at(-1);
      const read = () => readFrom($('.app-card'), card);
      const goes = (i) => sentBy(app.next, () => press(document.querySelectorAll('.app-chips button')[i]));
      const opens = async () => {
        if (!$('.app-card .buses')) await press($('.app-card .compare button'));
      };
      const sentBy = async (list, act) => {
        const before = list().length;
        await act();
        return list()[before] ?? null;
      };
      const page = {
        read,
        told: heard.told,
        newest: () => app.next().at(-1),
        async press(name) {
          if (name === 'there' || name === 'back') {
            const sent = await goes(name === 'there' ? 1 : 0);
            await opens();
            return sent;
          }
          if (name === 'save' || name === 'second') return sentBy(steps, () => press(read().tap(name)));
          if (name === 'button') return sentBy(app.signals, () => press($('#tab-now .remove-today')));
          return sentBy(app.next, refreshed);
        },
        async answer(one, name, how) {
          if (how === 'refused') await one.answer({ error: 'That bus has gone' }, { status: 409 });
          else if (['lost', 'landed', 'fails'].includes(how)) await one.fails();
          else if (how === 'kept') await one.answer(compared(card, name === 'there' ? 'kept' : 'first', 'old'), keptBefore(first.at));
          else await one.answer(compared(card, name, how));
          await opens();
          if (!['refresh', 'newer', 'again', 'fresh', 'there', 'back'].includes(name)) return;
          const at = app.asked.indexOf(one);
          const list = [app.asked[at - 1], app.asked[at + 1]].find((x) => x?.path === '/api/me/day' && !x.done);
          if (list) await (how === 'fails' ? list.fails() : list.answer(DAY));
        },
      };
      assert.deepEqual(await faultsIn(order, page), []);
    });
}
