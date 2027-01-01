import test from 'node:test';
import assert from 'node:assert/strict';
import { $, CARD, DAY, NINE, openApp, setNow } from './_app.mjs';
import { settle } from './_dom.mjs';
import { ORDERS, compared, faultsIn, keptBefore, nameOf, readFrom } from './_orders.mjs';
import { refreshed } from './_world.mjs';

const press = async (el) => {
  el?.click();
  await settle(20);
};

export function takesCardsInOrder(part, parts) {
  test.afterEach(() => setNow(NINE));

  for (const order of ORDERS.filter((_, i) => i % parts === part))
    test(`cards in order: ${nameOf(order)}`, async () => {
      const app = await openApp();
      await app.day()[0].answer(DAY);
      await app.next()[0].answer(compared(CARD, 'first', 'old'));
      await press($('.app-card .compare button'));
      const steps = () => app.asked.filter((x) => x.path === '/api/me/step');
      const first = app.next()[0];
      const read = () => readFrom($('.app-card'), CARD);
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
          else if (how === 'lost' || how === 'fails') await one.fails();
          else if (how === 'kept') await one.answer(compared(CARD, name === 'there' ? 'kept' : 'first', 'old'), keptBefore(first.at));
          else await one.answer(compared(CARD, name, how));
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
