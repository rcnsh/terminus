import test from 'node:test';
import assert from 'node:assert/strict';
import { $, CARD, DAY, drawn, openApp } from './_app.mjs';

const IPAD =
  'Mozilla/5.0 (iPad; CPU OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';
const onIPad = { install: () => Object.defineProperty(navigator, 'userAgent', { value: IPAD, configurable: true }) };

for (const [lang, words] of [
  ['en', 'Tap  in Safari.'],
  ['zh', '在 Safari 中点按。'],
])
  test(`the install steps name no place for Share, which an iPad has at the top: ${lang}`, async () => {
    await openApp({ place: onIPad, lang });
    assert.equal($('.install-steps li').textContent, words);
  });

for (const [lang, words] of [
  ['en', ['Date', 'Today', 'Tomorrow']],
  ['zh', ['日期', '今天', '明天']],
])
  test(`Go later asks for a date, not a day of the week: ${lang}`, async () => {
    const places = [{ key: 'gym', label: 'Gym' }];
    const app = await openApp({ lang, profile: { version: 1, places, trips: [], pinnedStops: [], seen: [], clock: '24' } });
    await app.day()[0].answer(DAY);
    await app.next()[0].answer({ ...CARD, places });
    [...document.querySelectorAll('.app-chips button')].find((x) => x.textContent === 'Gym').click();
    await drawn();
    $('#go-later').click();
    await drawn();
    const days = [...document.querySelectorAll('[aria-labelledby="go-later-day"] label')].map((x) => x.textContent);
    assert.deepEqual([$('#go-later-day').textContent, ...days.slice(0, 2)], words);
  });
