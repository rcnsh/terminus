import test from 'node:test';
import assert from 'node:assert/strict';
import { CARD, DAY, NINE, drawn, everyHalfMinute, fakePlace, fixAt, minutes, openApp, setNow } from './_app.mjs';
import { pass } from './_clock.mjs';
import { makeD1 } from '../../api/test/_d1.mjs';
import { installGlobals, makeCtx, makeEnv, makeFetch } from '../../api/test/_stubs.mjs';
import { openSession } from '../../api/src/accounts/accounts.ts';
import worker from '../../api/src/index.ts';

const HERE = 1.29;
const NEAR = 1.2902;
const FAR = 1.295;
const cls = (arriveByMin, to) => ({ day: 4, arriveByMin, endMin: arriveByMin + 45, to, label: to, venue: '' });
const THREE_CLASSES = { home: { stops: ['PGP'] }, manual: [cls(600, 'UTOWN'), cls(720, 'COM3'), cls(840, 'KR-MRT')] };

const answerAll = async (app) => {
  for (const one of app.asked) if (!one.done) await one.answer(one.path.endsWith('/day') ? DAY : CARD);
};

async function comeBack(app, afterMs) {
  await answerAll(app);
  setNow(Date.now() + afterMs);
  document.dispatchEvent(new Event('visibilitychange'));
  await drawn();
}

async function poll(app, place, fix) {
  await answerAll(app);
  setNow(Date.now() + 30_000);
  const polled = everyHalfMinute();
  await pass(100);
  if (fix) await place.arrives(fixAt(fix));
  await pass(1_500);
  await polled;
  await drawn();
}

async function replayed(asked) {
  const now = Date.now;
  const before = { fetch: globalThis.fetch, caches: globalThis.caches };
  const feed = makeFetch();
  installGlobals(feed, NINE);
  const db = makeD1();
  db._db.prepare("INSERT INTO users (id, email, created, last_seen) VALUES ('u', NULL, ?, ?)").run(NINE, NINE);
  db._db.prepare("INSERT INTO profiles VALUES ('u', ?, 1)").run(JSON.stringify(THREE_CLASSES));
  const headers = { authorization: `Bearer ${await openSession(db, 'u', 'device', 'Phone', NINE)}` };
  const env = { ...makeEnv(), DB: db };
  try {
    for (const { path, query, at } of asked) {
      Date.now = () => at;
      const ctx = makeCtx();
      const res = await worker.fetch(new Request(`https://bus.example.test${path}?${new URLSearchParams(query)}`, { headers }), env, ctx);
      assert.equal(res.status, 200);
      await ctx.settle();
    }
  } finally {
    Date.now = now;
    Object.assign(globalThis, before);
  }
  return { arrivals: feed.counts.shuttle, lta: feed.counts.public };
}

const fresh = () => ({ kept: fixAt(HERE) });
const twoMinutesOld = () => ({ kept: fixAt(HERE, { ageMs: minutes(2) }) });

for (const [name, known, then, counts] of [
  ['opened with a fresh place', fresh, null, { next: 1, day: 1, arrivals: 4 }],
  ['opened, the new fix under 50 m away', twoMinutesOld, (_, place) => place.arrives(fixAt(NEAR)), { next: 1, day: 1, arrivals: 4 }],
  ['opened, the new fix over 50 m away', twoMinutesOld, (_, place) => place.arrives(fixAt(FAR)), { next: 2, day: 2, arrivals: 7 }],
  ['opened with no place, then a fix', () => ({}), (_, place) => place.arrives(fixAt(FAR)), { next: 2, day: 1, arrivals: 6 }],
  ['opened with no place, and no fix', () => ({}), (_, place) => place.fails(), { next: 1, day: 1, arrivals: 3 }],
  [
    'opened with no place, a fix only at the next poll, then two more polls',
    () => ({}),
    async (app, place) => {
      await place.fails();
      for (let i = 0; i < 3; i++) await poll(app, place, FAR);
    },
    { next: 4, day: 2, arrivals: 17 },
  ],
  ['open for one refresh', fresh, (app, place) => poll(app, place, HERE), { next: 2, day: 1, arrivals: 6 }],
  [
    'opened again after a minute and a half, over 50 m on',
    fresh,
    async (app, place) => {
      await comeBack(app, 90_000);
      await place.arrives(fixAt(FAR));
    },
    { next: 3, day: 2, arrivals: 11 },
  ],
  [
    'opened ten times in two minutes, 60 m on each time',
    fresh,
    async (app, place) => {
      for (let i = 1; i <= 10; i++) {
        await comeBack(app, 12_000);
        await place.arrives(fixAt(HERE + i * 0.00054));
      }
    },
    { next: 13, day: 3, arrivals: 19 },
  ],
])
  test(`with three classes left, ${name}: so many requests, and so many calls to NUS`, async () => {
    setNow(NINE);
    const place = fakePlace(known());
    const app = await openApp({ place });
    await pass(130);
    await then?.(app, place);
    await answerAll(app);
    const asked = app.asked.filter((x) => /^\/api\/me\/(next|day)$/.test(x.path));
    const { arrivals, lta } = await replayed(asked);
    assert.deepEqual({ next: app.next().length, day: app.day().length, arrivals, lta }, { ...counts, lta: 0 });
  });
