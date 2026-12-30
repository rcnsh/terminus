#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

function* orders(items) {
  if (!items.length) yield [];
  for (const item of items) {
    for (const rest of orders(items.filter((other) => other !== item))) yield [item, ...rest];
  }
}

async function webOrders() {
  for (const wide of [false, true]) {
    for (const hit of [false, true]) {
      for (const order of orders(['card', 'day', 'cache'])) {
        const at = await opened({ known: fix(HERE), wide });
        const done = new Set();
        for (const event of order) {
          if (event === 'card') await at.next()[0].answer(titled('Live'));
          if (event === 'day') await at.day()[0].answer(planOf('Live list'));
          if (event === 'cache') at.now.kept(at.now.to.get(), hit ? copyOf(titled('Old')) : null, copyOf(planOf('Old list')));
          done.add(event);
          const label = JSON.stringify({ wide, hit, order, event });
          if (done.has('card')) assert.equal(at.title(), 'Live', label);
          if (done.has('day') && (wide || done.has('card'))) assert.equal(at.today(), 'Live list', label);
        }
      }
    }
  }
}

async function gateOrders() {
  for (const freshMs of [5_000, 15_000]) {
    for (let failed = 0; failed < 8; failed++) {
      for (const order of orders([0, 1, 2])) {
        const gate = makeDurableObjects(FeedGate).get('key');
        const post = async (path, body) =>
          (await gate.fetch('https://gate.internal/' + path, { method: 'POST', body: JSON.stringify(body) })).json();
        const label = JSON.stringify({ freshMs, failed, order });
        const claim = () => post('claim', { freshMs, askedAt: Date.now() });
        const times = [0, 1, 2].map((i) => FROZEN_NOW + i * freshMs);
        for (const time of times) {
          Date.now = () => time;
          assert.deepEqual(await claim(), { go: true, claimed: time }, label);
        }
        const value = (i) => (failed & (1 << i) ? null : 'answer' + i);
        for (const i of order) assert.deepEqual(await post('put', { claimed: times[i], value: value(i) }), { ok: i === 2 }, label);
        Date.now = () => times[2] + freshMs - 1;
        assert.deepEqual(await claim(), { value: value(2) }, label);
      }
    }
  }
}

async function tripOrders() {
  const failures = [];
  for (const order of orders(['due', 'idle', 'wakeNote', 'stepNote'])) {
    if (order.indexOf('due') > order.indexOf('wakeNote') || order.indexOf('idle') > order.indexOf('stepNote')) continue;
    const hold = () => ({
      reached: Promise.withResolvers(),
      send: Promise.withResolvers(),
      sent: Promise.withResolvers(),
      acknowledge: Promise.withResolvers(),
    });
    const pending = { due: hold(), idle: hold() };
    const wrap = (f) => async (input, init) => {
      if (!String(typeof input === 'string' ? input : input.url).startsWith(FCM_SEND)) return f(input, init);
      const h = pending[JSON.parse(init.body).message.data.phase];
      h.reached.resolve(true);
      await h.send.promise;
      const res = await f(input, init);
      h.sent.resolve();
      await h.acknowledge.promise;
      return res;
    };
    const { call, phone, mac, next, fcm, TRIPS, clock, alarm } = await setup({ wrap });
    await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
    await next(phone);
    let wake;
    for (let n = 0; n < 6; n++) {
      clock(alarm());
      wake = TRIPS.fireAlarms();
      if (await Promise.race([pending.due.reached.promise, wake.then(() => false)])) break;
    }
    assert.ok(await Promise.race([pending.due.reached.promise, wake.then(() => false)]), 'missing due push');
    clock(Date.now() + 2_000);
    const stepAt = Date.now();
    const { trip, later } = (await next(mac)).card.step;
    assert.ok(trip && later);
    const step = call('/api/me/step', { method: 'POST', token: mac, body: { trip, to: later } });
    assert.ok(await Promise.race([pending.idle.reached.promise, step.then(() => false)]), 'missing step push');
    for (const event of order) {
      if (event === 'wakeNote') {
        pending.due.acknowledge.resolve();
        await wake;
      } else if (event === 'stepNote') {
        pending.idle.acknowledge.resolve();
        assert.equal((await (await step).json()).card.phase, 'idle');
      } else {
        pending[event].send.resolve();
        await pending[event].sent.promise;
      }
    }
    const note = stored(TRIPS).get('pushed');
    const delay = alarm() - Date.now();
    assert.ok(Number.isFinite(delay) && delay > 0);
    assert.equal(fcm.sent.length, 2);
    clock(alarm());
    await TRIPS.fireDue(Date.now());
    const phases = fcm.sent.map((m) => m.data.phase);
    const trace = { order, phase: note.phase, changeMs: note.at - stepAt, delay, phases };
    console.log(JSON.stringify(trace));
    if (note.at < stepAt) failures.push([order, 'old wake replaced newer step']);
    if (phases.at(-1) !== 'idle') failures.push([order, 'last accepted push still due after alarm']);
  }
  assert.deepEqual(failures, []);
}

const cases = {
  web: ['web', 'web-now', webOrders],
  gate: ['api', 'feedgate', gateOrders],
  trip: ['api', 'push', tripOrders],
};
const targets = process.argv.slice(2);
for (const target of targets.length ? targets : Object.keys(cases)) {
  const [app, suite, run] = cases[target];
  const cwd = 'apps/' + app + '/test';
  const fixture = readFileSync(cwd + '/' + suite + '.test.js', 'utf8');
  const input = [fixture, orders.toString(), "test('Bounded " + target + "', { timeout: 15000 }, " + run.toString() + ');'].join('\n');
  const result = spawnSync(process.execPath, ['--input-type=module', '--test-name-pattern=^Bounded ', '-'], {
    cwd,
    input,
    timeout: 25_000,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = 1;
}
