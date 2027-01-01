import { FROZEN_NOW, installGlobals, makeCtx, makeDurableObjects, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import worker from '../src/index.ts';
import { openSession } from '../src/accounts/accounts.ts';
import { Trip } from '../src/push/tripdo.ts';
import { timingOf } from '../src/timing.ts';

const BUSES = [
  { name: 'D2', arrivalTime: '9', nextArrivalTime: '19', passengers: 'low', arrivalTime_veh_plate: 'PA1234A' },
  { name: 'R2', arrivalTime: '6', nextArrivalTime: '18', passengers: 'medium' },
];
export const TRIP = '4:600:UTOWN';
export const LATER = '4:720:COM3';
export const PROFILE = {
  home: { stops: ['PGP'] },
  manual: [
    { day: 4, arriveByMin: 600, endMin: 660, to: 'UTOWN', label: 'GEA1000 @ UTown', venue: '' },
    { day: 4, arriveByMin: 720, endMin: 780, to: 'COM3', label: 'CS2030 @ COM1', venue: '' },
  ],
};

export const quiet = (t) => {
  const error = console.error;
  const said = [];
  console.error = (...args) => said.push(args.join(' '));
  t.after(() => (console.error = error));
  return said;
};

const AT_STOPS = Object.fromEntries(['PGP', 'PGPR', 'UTOWN', 'COM3', 'KR-MRT', 'CLB'].map((s) => [s, BUSES]));

export async function tripWorld({ profile = PROFILE, extra = {}, fcm = null, byStop = AT_STOPS } = {}) {
  const feed = makeFetch({ byStop, fcm });
  installGlobals(feed);
  const env = { ...makeEnv(), DB: makeD1(), ...extra };
  env.TRIPS = makeDurableObjects(Trip, () => env);
  const account = async (id, saved = profile) => {
    env.DB._db
      .prepare('INSERT INTO users (id, email, created, last_seen) VALUES (?, ?, ?, ?)')
      .run(id, `${id}@u.nus.edu`, FROZEN_NOW, FROZEN_NOW);
    env.DB._db.prepare('INSERT INTO profiles VALUES (?, ?, 1)').run(id, JSON.stringify(saved));
    const device = async (name) => ({ authorization: `Bearer ${await openSession(env.DB, id, 'device', name, FROZEN_NOW)}` });
    return { phone: await device('Phone'), mac: await device('Mac') };
  };
  const start = async (method, path, headers, body) => {
    const ctx = makeCtx();
    const init =
      body === undefined
        ? { method, headers }
        : { method, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) };
    const res = await worker.fetch(new Request(`https://bus.example.test${path}`, init), env, ctx);
    const waited = timingOf(res).waitedCalls.trip;
    return { res, waited, json: await res.json(), settle: () => ctx.settle(), timing: timingOf(res) };
  };
  const call = async (...args) => {
    const out = await start(...args);
    await out.settle();
    await env.TRIPS.settle();
    return { ...out, told: out.timing.calls.trip - out.waited };
  };
  const clock = (ms) => installGlobals(feed, ms);
  return { env, feed, clock, call, start, account, ...(await account('u')) };
}
