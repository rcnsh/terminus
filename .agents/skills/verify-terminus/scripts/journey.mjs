#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const dir = await mkdtemp(join(tmpdir(), 'terminus-proof-'));
console.log(dir);
const socket = createServer().listen(0, '127.0.0.1');
await once(socket, 'listening');
const port = socket.address().port;
await new Promise((resolve) => socket.close(resolve));
const origin = 'http://127.0.0.1:' + port;
const at = '2026-10-09T01:26:00Z';
const offline = 'data:text/javascript,globalThis.fetch=async()=>{throw Error("External fetch blocked")}';
const stub = spawn(process.execPath, ['--import', offline, 'apps/api/scripts/dev/dev-stub.mjs'], {
  env: { PORT: String(port), STUB_HOST: '127.0.0.1', STUB_NOW: at, CLASS_IN_MIN: '34' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const closed = once(stub, 'close');
const stop = () => stub.kill();
process.once('exit', stop);
const startup = setTimeout(stop, 15_000);
let browser;
try {
  let log = '';
  const ready = 'dev API with fake buses on http://localhost:' + port;
  for await (const chunk of stub.stdout.iterator({ destroyOnReturn: false })) {
    log += chunk;
    if (log.includes(ready)) break;
  }
  clearTimeout(startup);
  assert.ok(log.includes(ready) && stub.exitCode === null, 'stub failed to bind');
  const request = async (path, method = 'GET') => {
    const res = await fetch(origin + '/__stub/' + path, { method, redirect: 'error' });
    assert.ok(res.ok, path);
    return res;
  };
  await request('freeze', 'POST');
  const before = await (await request('feeds')).json();
  assert.deepEqual(before, { arrivals: {}, buses: {}, lta: {} });
  browser = await chromium.launch({
    args: ['--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=<-loopback>;127.0.0.1:' + port],
  });
  const ctx = await browser.newContext({
    serviceWorkers: 'block',
    viewport: { width: Number(process.env.WIDTH ?? 390), height: 844 },
    colorScheme: process.env.SCHEME ?? 'light',
    locale: 'en-GB',
  });
  await ctx.route('**/*', (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()));
  await ctx.routeWebSocket('**/*', (socket) => socket.close());
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(12_000);
  await page.clock.install({ time: new Date(at) });
  const shot = (name) => page.screenshot({ animations: 'disabled', path: join(dir, name + '.png') });
  const tab = (name) => page.locator('.tabbar').getByText(name, { exact: true }).click();
  const visible = (text) => page.getByText(text, { exact: true }).filter({ visible: true }).first();
  const response = (path) => page.waitForResponse((r) => new URL(r.url()).pathname === '/api/me/' + path);
  const next = response('next');
  await page.goto(origin + '/__stub/session');
  const first = await (await next).json();
  const time = (iso) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Asia/Singapore', hour: '2-digit', minute: '2-digit' });
  const check = async (answer) => {
    const leave = time(answer.leave.at);
    await page.locator('.journey .time').filter({ hasText: leave }).first().waitFor();
    await page
      .locator('.today-list')
      .getByText('Leave by ' + leave + ' ·')
      .filter({ visible: true })
      .first()
      .waitFor();
  };
  await check(first);
  await shot('01-now');
  const compare = page.getByRole('button', { name: 'Compare buses' });
  const panel = page.locator('.buses');
  const buses = panel.locator('.bus-row');
  const lists = async (answer) => {
    const last = answer.card.compare.rows.at(-1);
    await buses.filter({ hasText: last.journey.bus.board }).filter({ hasText: last.journey.arrive }).first().waitFor();
    assert.equal(await buses.and(page.locator('[aria-pressed=true]')).count(), 1);
  };
  const posted = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/me/step') posted.push('step');
  });
  const initial = await (await request('feeds')).json();
  await compare.click();
  await lists(first);
  await check(first);
  await panel.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await shot('02-compare');
  assert.deepEqual(await (await request('feeds')).json(), initial);
  const again = response('next');
  await page.reload();
  const reopened = await (await again).json();
  assert.equal(reopened.leave.board, first.leave.board);
  assert.equal(reopened.card.remindAt, first.card.remindAt);
  await check(reopened);
  assert.equal(await compare.getAttribute('aria-expanded'), 'false');
  await compare.click();
  const fresh = response('next');
  await request('skip?min=8', 'POST');
  await page.clock.fastForward(480_000);
  const updated = await (await fresh).json();
  assert.notEqual(updated.asOf, reopened.asOf);
  await lists(updated);
  await check(updated);
  assert.deepEqual(posted, []);
  assert.notDeepEqual(updated.card.compare, reopened.card.compare);
  await panel.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await shot('02-refresh');
  const choose = async (row) => {
    const step = response('step');
    await row.click();
    return (await step).json();
  };
  const later = updated.card.compare.rows.findIndex((r) => r.selected) + 1;
  assert.ok(updated.card.compare.rows[later]?.to, 'no later bus to choose');
  const chosen = await choose(buses.filter({ hasText: updated.card.compare.rows[later].journey.leave }).last());
  assert.equal(chosen.leave.board, updated.card.compare.rows[later].to.board);
  await check(chosen);
  await panel.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await shot('02-chosen');
  assert.match(await compare.textContent(), /Your choice/);
  const kept = response('next');
  await page.reload();
  const reloaded = await (await kept).json();
  assert.equal(reloaded.leave.board, chosen.leave.board);
  await check(reloaded);
  await compare.click();
  const back = await choose(buses.filter({ hasText: 'Recommended' }));
  assert.equal(back.leave.board, updated.leave.board);
  await check(back);
  assert.doesNotMatch(await compare.textContent(), /Your choice/);
  assert.deepEqual(posted, ['step', 'step']);
  await tab('Buses');
  await visible('Use your location to see stops near you.').waitFor();
  await shot('03-nearby');
  await visible('Pinned').click();
  await page.locator('.bt-no-pins').waitFor();
  await visible('Services').click();
  await visible('D2').click();
  await visible('3 buses running').waitFor();
  await shot('04-buses');
  await tab('Map');
  const line = page.getByRole('button', { name: 'D2: show its line and live buses' });
  await line.click();
  await page.locator('.map-tab').getByText('3 buses on D2').waitFor({ state: 'attached' });
  assert.equal(await line.getAttribute('aria-pressed'), 'true');
  const map = page.getByRole('region', { name: 'Campus map' });
  const canvas = map.locator('canvas.maplibregl-canvas');
  const failed = map.locator('.map-empty');
  await canvas.or(failed).first().waitFor();
  assert.equal(await failed.isVisible(), false, 'campus map failed to load');
  await canvas.waitFor();
  await shot('05-map');
  await tab('Settings');
  await visible('Timetable').click();
  await visible('GEA1000 @ UTown').waitFor();
  await visible('Add a class or commitment by hand').waitFor();
  await shot('06-timetable');
  assert.deepEqual(errors, []);
  const after = await (await request('feeds')).json();
  const report = {
    cards: [first, reopened, updated, chosen, back].map((a) => ({
      leave: time(a.leave.at),
      arrive: a.card.journey.arrive,
      buses: a.card.compare.rows.map((r) => [r.label, r.selected, r.journey.leave]),
    })),
    before,
    initial,
    after,
  };
  await writeFile(join(dir, 'journey.json'), JSON.stringify(report, null, 2));
  console.log(report);
} finally {
  clearTimeout(startup);
  stop();
  await browser?.close();
  await closed;
  process.off('exit', stop);
}
