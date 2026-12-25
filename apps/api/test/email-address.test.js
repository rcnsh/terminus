import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeEmail } from '../src/accounts/accounts.ts';
import { KNOWN, world } from './_form.mjs';

const TAKEN_BEFORE = /^[a-z0-9._%+-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
const CANNOT_BE_MAILED = /^\.|\.\.|\.@|\.[a-z]{64,}$/;

const everyName = (letters, longest) => {
  let names = [''];
  const all = [];
  for (let n = 0; n < longest; n++) {
    names = names.flatMap((name) => [...letters].map((c) => name + c));
    all.push(...names);
  }
  return all;
};

test('of the addresses taken before, only those no mail service can be handed are refused', () => {
  const names = [...everyName('a0._%+-', 5), 'x'.repeat(64), `${'x.'.repeat(31)}xx`];
  const domains = [
    'u.nus.edu',
    'nus.edu.sg',
    'x.co',
    'a-b.example',
    'a--b.example',
    'xn--fiq228c.example',
    '1.example',
    `${'d'.repeat(63)}.com`,
    `example.${'t'.repeat(63)}`,
    `example.${'t'.repeat(64)}`,
  ];
  let refused = 0;
  for (const address of [...names.map((n) => `${n}@u.nus.edu`), ...domains.map((d) => `friend+a.b@${d}`)]) {
    assert.match(address, TAKEN_BEFORE);
    const now = normalizeEmail(address);
    assert.equal(now, CANNOT_BE_MAILED.test(address) ? null : address, address);
    if (now === null) refused++;
  }
  assert.ok(refused > 0);
});

const REAL = [
  'e0123456@u.nus.edu',
  'tan.ah.kow@nus.edu.sg',
  'tan_ah-kow@comp.nus.edu.sg',
  'first.last+terminus.beta@gmail.com',
  '_name_@example.com',
  '-name-@example.com',
  'name-@example.com',
  'name+@example.com',
  '+65912@example.com',
  '50%off@example.com',
  'a@b.co',
];
test('the shapes people have are all taken', () => {
  for (const address of REAL) assert.equal(normalizeEmail(` ${address.toUpperCase()} `), address);
});

const UNMAILABLE = ['friend+1..x@u.nus.edu', 'friend+x.@u.nus.edu', '.friend@u.nus.edu', 'friend.@u.nus.edu', 'fri..end@u.nus.edu'];
for (const [route, path, fresh] of [
  ['the form', '/api/auth/login', 200],
  ['an app', '/api/auth/app/start', 201],
])
  test(`${route}: an address that cannot be mailed gets the 400 of any invalid one, and nothing is claimed for it`, async () => {
    const w = world();
    for (const email of [...UNMAILABLE, 'not an address']) {
      const res = await w.post(path, { email, device: 'P' });
      assert.deepEqual([res.status, await res.json()], [400, { error: 'enter a valid email address' }], email);
    }
    assert.deepEqual([w.row('SELECT COUNT(*) AS n FROM inbox_mail').n, w.to(), w.env.RL_MAIL.used.size], [0, [], 0]);
    assert.equal((await w.post(path, { email: KNOWN, device: 'P' })).status, fresh);
    assert.deepEqual(w.to(), [KNOWN]);
  });
