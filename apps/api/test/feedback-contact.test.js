import test from 'node:test';
import assert from 'node:assert/strict';

import { makeAnalytics } from './_stubs.mjs';
import { makeEmail } from './_d1.mjs';
import { cookieFor, joinInBrowser, send, startOn } from './_caller.mjs';
import { withWatch, world } from './_setups.mjs';

const CONTACT = '@kentridge on Telegram';

function reporting() {
  const w = world();
  const email = makeEmail();
  Object.assign(w.env, {
    EMAIL: email,
    EMAIL_FROM: 'terminus@example.test',
    ALERT_EMAIL: 'ops@example.test',
    HEALTH_TOKEN: 'op',
    AE: makeAnalytics(),
  });
  const report = (by, body) => w.ask('/api/me/feedback', by, 'POST', { note: 'It never came', platform: 'ios', ...body });
  return { ...w, email, report };
}

test('a report from any device is kept, with no email asked for', async () => {
  const w = reporting();
  const { phone, watch } = await withWatch(w.env);
  for (const by of [phone, watch, { cookie: await cookieFor(w.env) }]) assert.equal((await w.report(by)).status, 201);
  assert.equal(w.rows('SELECT 1 FROM feedback').length, 3);
});

test('the contact line reaches the dashboard and the export, and no email, analytics or log', async (t) => {
  const w = reporting();
  const logged = ['log', 'warn', 'error', 'info'].map((level) => t.mock.method(console, level, () => {}));
  const phone = { token: await startOn(w.env) };
  assert.equal((await w.report(phone, { contact: `  ${CONTACT}\n` })).status, 201);
  assert.equal((await w.report(phone, { contact: '   ' })).status, 201);
  const exported = (await w.ask('/api/me/export', phone)).body;
  assert.deepEqual(exported.feedback.map((f) => f.contact).toSorted(), [CONTACT, null].toSorted());
  const stats = await (await send(w.env, '/api/admin/stats', { headers: { 'x-health-token': 'op' } })).json();
  assert.deepEqual(stats.feedback.latest.map((f) => f.contact).toSorted(), [CONTACT, null].toSorted());
  assert.equal(w.email.sent.length, 2);
  const elsewhere = JSON.stringify([w.email.sent, w.env.AE.events, logged.map((m) => m.mock.calls.map((c) => c.arguments))]);
  assert.doesNotMatch(elsewhere, /kentridge|contact/i);
});

test('a contact line is one line of at most 100 characters', async () => {
  const w = reporting();
  const phone = { token: await startOn(w.env) };
  const kept = () => w.rows('SELECT reply_to AS contact FROM feedback ORDER BY rowid DESC LIMIT 1')[0].contact;
  await w.report(phone, { contact: 'a\r\nb\tc\u0000d\u2028e' });
  assert.equal(kept(), 'a b c d e');
  assert.equal((await w.report(phone, { contact: 'x'.repeat(100) })).status, 201);
  assert.equal(kept(), 'x'.repeat(100));
  const long = await w.report(phone, { contact: 'x'.repeat(101) });
  assert.deepEqual([long.status, long.body], [400, { error: 'keep the contact line to 100 characters' }]);
  const zh = await w.report({ ...phone, headers: { 'accept-language': 'zh-CN' } }, { contact: 'x'.repeat(101) });
  assert.match(zh.body.error, /100/);
  assert.match(zh.body.error, /[\u4e00-\u9fff]/);
});

test('reports are held per address, whatever account sends them', async () => {
  const w = reporting();
  const asked = [];
  w.env.RL_AUTH = { limit: async ({ key }) => (asked.push(key), { success: false }) };
  const { status } = await w.report({ token: await startOn(w.env) });
  assert.equal(status, 429);
  assert.match(asked.at(-1), /^report:/);
  assert.equal(w.rows('SELECT 1 FROM feedback').length, 0);
});

test('a report and its contact line go with the setup', async () => {
  const w = reporting();
  const phone = { token: await startOn(w.env) };
  await w.report(phone, { contact: CONTACT });
  assert.equal(w.rows('SELECT reply_to AS contact FROM feedback')[0].contact, CONTACT);
  await w.ask('/api/me', phone, 'DELETE');
  assert.equal(w.rows('SELECT 1 FROM feedback').length, 0);
});

test('only the reporting session exports its contact even if another device pairs later', async () => {
  const w = reporting();
  const phone = { token: await startOn(w.env) };
  await w.report(phone, { contact: CONTACT });
  const browser = { cookie: await joinInBrowser(w.env, phone) };
  const contact = async (by) => (await w.ask('/api/me/export', by)).body.feedback[0].contact;
  assert.equal(await contact(browser), null);
  assert.equal(await contact(phone), CONTACT);
  await w.ask('/api/auth/logout', phone, 'POST');
  assert.equal(await contact(browser), null);
  assert.equal(w.rows('SELECT reply_to FROM feedback')[0].reply_to, CONTACT);
});
