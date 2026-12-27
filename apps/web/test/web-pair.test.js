import test from 'node:test';
import assert from 'node:assert/strict';
import { page, settle } from './_dom.mjs';
import { read, useLang } from './_web.mjs';

const BODY = /<main[\s\S]*<\/main>/.exec(read('pair/index.html'))[0];
let visits = 0;

async function open(query) {
  page({ url: `https://terminus.run/pair/${query}`, html: BODY });
  useLang('en');
  await import(new URL(`../public/pair/pair.js?visit=${++visits}`, import.meta.url).href);
  await settle();
  const isShown = (id) => !document.getElementById(id).hidden;
  return { hasCode: isShown('with-code'), saysNone: isShown('no-code'), last: document.getElementById('type-code').textContent };
}

test('a link with a code shows it', async () => {
  assert.deepEqual(await open('?code=abc-234'), { hasCode: true, saysNone: false, last: 'Type the code above' });
  assert.equal(document.querySelector('.flaps').getAttribute('aria-label'), 'ABC 234');
});

for (const query of ['', '?code=', '?code=AB12'])
  test(`a link without a whole code says so: ${query || 'nothing'}`, async () => {
    assert.deepEqual(await open(query), { hasCode: false, saysNone: true, last: 'Type the code from your other device' });
    assert.equal(document.querySelector('.flap'), null);
  });
