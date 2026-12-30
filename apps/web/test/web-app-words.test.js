import test from 'node:test';
import assert from 'node:assert/strict';
import { $, openApp } from './_app.mjs';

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
