import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { cookieOf, world } from './_form.mjs';
import { source, workerd } from './_workerd.mjs';
import { onlyCookie } from '../src/cookies.ts';
import { SESSION_COOKIE } from '../src/accounts/accounts.ts';
import { langOfRequest } from '../src/i18n.ts';

const TRIMMED = { 'U+00A0': '\u00a0', 'U+2000': '\u2000', 'U+000B': '\v', 'U+000C': '\f', 'U+FEFF': '\ufeff' };
const LANG = 'terminus-lang';
const NAMES = [SESSION_COOKIE, LANG];

const CASES = NAMES.flatMap((name) => [
  ...Object.entries(TRIMMED).flatMap(([what, c]) => [
    [`${what} before ${name}`, name, `${c}${name}=EVIL`, null],
    [`${what} before ${name}, after another cookie`, name, `a=1; ${c}${name}=EVIL`, null],
    [`${what} after ${name}`, name, `${name}${c}=EVIL`, null],
    [`${what} before ${name}, beside the real one`, name, `${c}${name}=EVIL; ${name}=real`, 'real'],
  ]),
  [`${name} alone`, name, `${name}=real`, 'real'],
  [`${name} among others`, name, `a=1; ${name}=real; b=2`, 'real'],
  [`${name} with no space, two spaces or a tab before it`, name, `a=1;${name}=real;  ${name}=real;\t${name}=real`, 'real'],
  [`${name} in another case`, name, `${name.toUpperCase()}=EVIL`, null],
  [`a name that only ends in ${name}`, name, `x${name}=EVIL; x=${name}=EVIL`, null],
  [`${name} planted before the real one`, name, `${name}=EVIL; ${name}=real`, null],
  [`${name} planted after the real one`, name, `${name}=real; ${name}=EVIL`, null],
  [`${name} emptied beside the real one`, name, `${name}=; ${name}=real`, null],
  [`${name} with nothing in it`, name, `${name}=`, null],
  [`${name} with an = in it`, name, `${name}=a=b`, 'a=b'],
]);

test('a cookie counts only under its exact name, and only when the header gives it one value', () => {
  for (const [what, name, header, want] of CASES) assert.equal(onlyCookie(header, name), want, what);
  assert.equal(onlyCookie(null, SESSION_COOKIE), null);
});

test('and in workerd, from the bytes on the wire', async (t) => {
  const get = await workerd(t, {
    'main.mjs': `import { onlyCookie } from './cookies.mjs';
      export default { fetch(req) {
        const header = req.headers.get('cookie');
        return Response.json({ read: onlyCookie(header, new URL(req.url).searchParams.get('name')), first: header?.codePointAt(0) });
      } };`,
    'cookies.mjs': source('cookies.ts'),
  });
  const ask = async (name, ...headers) =>
    JSON.parse(
      (
        await get(
          `/?name=${name}`,
          headers.map((h) => `Cookie: ${h}`),
        )
      ).body,
    );
  for (const [what, name, header, want] of CASES) assert.equal((await ask(name, header)).read, want, what);
  for (const c of [TRIMMED['U+00A0'], TRIMMED['U+2000'], TRIMMED['U+FEFF']])
    assert.equal((await ask(SESSION_COOKIE, `${c}a=1`)).first, c.codePointAt(0), 'the character reaches the Worker as itself');
  assert.notEqual((await ask(SESSION_COOKIE, `${SESSION_COOKIE}=real`, `${SESSION_COOKIE}=EVIL`)).read, 'EVIL', 'in two headers');
});

const LOOK_ALIKES = ['\u00a0', '\v', '\f'].map((c) => `${c}${SESSION_COOKIE}`);

test('a session under a look-alike name, or beside another, signs no one in', async () => {
  const w = world();
  const planted = cookieOf(await w.post('/api/auth/anon/web', {})).split('=')[1];
  const own = cookieOf(await w.post('/api/auth/anon/web', {})).split('=')[1];
  const reads = async (cookie) => (await w.get('/api/me', cookie)).status;
  assert.equal(await reads(`${SESSION_COOKIE}=${own}`), 200);
  for (const name of LOOK_ALIKES) {
    assert.equal(await reads(`a=1; ${name}=${planted}`), 401);
    assert.equal(await reads(`a=1; ${name}=${planted}; ${SESSION_COOKIE}=${own}`), 200);
  }
  for (const [one, two] of [
    [planted, own],
    [own, planted],
  ])
    assert.equal(await reads(`${SESSION_COOKIE}=${one}; ${SESSION_COOKIE}=${two}`), 401);
});

async function signUpWith(planted) {
  const w = world();
  const mine = cookieOf(await w.post('/api/auth/anon/web', {}));
  const token = mine.split('=')[1];
  const { id } = w.row('SELECT id FROM users WHERE email IS NULL');
  const { code } = await (await w.post('/api/me/pair-code', {}, { cookie: mine })).json();
  const cookie = `a=1; ${planted}=${token}`;
  await w.login('newcomer@u.nus.edu', { cookie });
  const done = await w.post('/api/auth/code', { email: 'newcomer@u.nus.edu', code: w.email.lastCode() }, { cookie });
  assert.equal(done.status, 200);
  assert.equal((await (await w.get('/api/me', cookieOf(done))).json()).email, 'newcomer@u.nus.edu');
  const theirs = w.row("SELECT id FROM users WHERE email = 'newcomer@u.nus.edu'").id;
  return { w, mine, token, id, code, theirs };
}

for (const planted of ['__Host-tm_n', '\u00a0__Host-tm_n', ...LOOK_ALIKES])
  test(`an account planted in a browser as ${JSON.stringify(planted)} has nothing to do with who signs up there`, async () => {
    const { w, mine, id, theirs } = await signUpWith(planted);
    assert.notEqual(theirs, id);
    assert.equal((await (await w.get('/api/me', mine)).json()).email, null, 'the planter’s own account, as empty as it was');
  });

test('planted as the real session cookie, which takes a browser that ignores the prefix, the account becomes theirs and shuts the planter out', async () => {
  const { w, mine, token, id, code, theirs } = await signUpWith(SESSION_COOKIE);
  assert.equal(theirs, id, 'a browser’s own account takes the email, as it always has');
  assert.equal((await w.get('/api/me', mine)).status, 401);
  for (const headers of [{}, { 'x-terminus-client': 'ios-watch/3.13.0' }])
    assert.equal((await w.post('/api/pair', { code, name: 'x' }, { headers })).status, 400);
  const other = await (await w.post('/api/auth/anon', {})).json();
  const headers = { authorization: `Bearer ${other.token}` };
  assert.equal((await w.post('/api/auth/app/merge', { anon: token, keep: 'device' }, { headers })).status, 400);
  assert.equal(w.row('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', id).n, 1);
});

test('the language cookie is read the same way', () => {
  const read = (cookie) => langOfRequest(new Request('https://x.test/', { headers: { cookie, 'accept-language': 'en' } }));
  assert.equal(read(`a=1; ${LANG}=zh; b=2`), 'zh');
  assert.equal(read(`${LANG}=zh; ${LANG}=zh`), 'zh');
  for (const cookie of [`\u00a0${LANG}=zh`, `a=1; \u00a0${LANG}=zh`, `a=1;\v${LANG}=zh`, `${LANG}=zh; ${LANG}=en`, `${LANG}=zhx`])
    assert.equal(read(cookie), 'en', JSON.stringify(cookie));
});

test('no other file reads the Cookie header', () => {
  const src = new URL('../src/', import.meta.url);
  const readers = fs
    .readdirSync(src, { recursive: true })
    .filter((f) => f.endsWith('.ts') && /headers\s*\.get\(\s*['"]cookie['"]/i.test(fs.readFileSync(new URL(f, src), 'utf8')));
  assert.deepEqual(readers.toSorted(), ['accounts/accounts.ts', 'i18n.ts']);
});
