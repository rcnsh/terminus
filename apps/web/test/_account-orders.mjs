import test from 'node:test';
import assert from 'node:assert/strict';

import { GOLDEN, KEPT, calls, comparing, pressIn, saves, toastText } from './_account.mjs';
import { settle } from './_dom.mjs';
import { compared, faultsIn, nameOf, notices, pairedBy, readFrom, readOrders } from './_orders.mjs';

const WITH_SKIP = { ...GOLDEN, card: { ...GOLDEN.card, actions: [{ id: 'skipped', label: 'Not going', trip: 'a' }] } };

export function takesAccountCardsInOrder(part, parts) {
  for (const order of readOrders.filter((_, i) => i % parts === part))
    test(`account cards in order: ${nameOf(order)}`, async (t) => {
      const card = pairedBy(order, WITH_SKIP);
      const page = await comparing(t);
      const heard = notices(toastText);
      t.after(heard.stop);
      await page.again(compared(card, 'first', 'old'));
      const read = () => readFrom(page.box, card);
      const sentBy = async (list, act) => {
        const before = list.length;
        act();
        await settle();
        return list[before] ?? null;
      };
      const faults = await faultsIn(order, {
        read,
        told: heard.told,
        newest: () => calls.next.at(-1),
        press(name) {
          if (name === 'save' || name === 'second') return sentBy(calls.pressed, () => read().tap(name).click());
          if (name === 'button') return sentBy(calls.pressed, () => pressIn(page.box, 'Not going'));
          return sentBy(calls.next, () => saves.set((n) => n + 1));
        },
        async answer(one, name, how) {
          if (how === 'refused') one.answer({ error: 'That bus has gone' }, 409);
          else if (['lost', 'landed', 'fails'].includes(how)) one.fails();
          else if (how === 'kept') one.answer(compared(card, 'first', 'old'), 200, KEPT);
          else one.answer(compared(card, name, how));
          await settle();
          if (page.box.querySelector('.buses')) return;
          page.box.querySelector('.compare button')?.click();
          await settle();
        },
      });
      assert.deepEqual(faults, []);
    });
}
