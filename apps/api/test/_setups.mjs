import { FROZEN_NOW, installGlobals, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import { ANDROID, IPHONE, MAC, joinInBrowser, joinWith, pairWatch, send, startOn } from './_caller.mjs';

export const DAY = 86_400_000;
export const FULL = 'that timetable is already on 5 devices, the most there can be; remove one in Devices first';
export const WRONG = 'that code is wrong or has expired';

export function world() {
  installGlobals(makeFetch());
  const db = makeD1();
  const cleared = [];
  const TRIPS = {
    settle: async () => {},
    idFromName: (id) => id,
    get: (id) => ({
      fetch: async (url) => {
        if (new URL(url).pathname === '/clear') cleared.push(id);
        return Response.json({ date: '2026-08-27', trips: {} });
      },
    }),
  };
  const env = { ...makeEnv(), DB: db, TRIPS };
  const rows = (sql, ...p) => db._db.prepare(sql).all(...p);
  return {
    env,
    db,
    cleared,
    rows,
    users: () => rows('SELECT id FROM users').map(({ id }) => id),
    everything: () => ['users', 'sessions', 'pair_codes', 'profiles'].map((t) => rows(`SELECT * FROM ${t}`)),
    at: (ms) => installGlobals(makeFetch(), FROZEN_NOW + ms),
    ask: async (path, by = {}, method = 'GET', body = undefined) => {
      const res = await send(env, path, { ...by, method, body });
      return { status: res.status, cookie: res.headers.get('set-cookie'), body: await res.json() };
    },
  };
}

export const status = async (w, by) => (await w.ask('/api/me', by)).status;

export async function devicesOf(w, by) {
  return (await w.ask('/api/me/devices', by)).body.devices;
}

export async function idOf(w, by) {
  return (await devicesOf(w, by)).find((d) => d.current).id;
}

export async function fullSetup(env) {
  const first = await startOn(env);
  const by = { token: first };
  return [
    by,
    { token: await joinWith(env, by, ANDROID, 'Pixel 9') },
    { token: await joinWith(env, by, MAC, 'MacBook') },
    { token: await joinWith(env, by, IPHONE, 'Old iPhone') },
    { cookie: await joinInBrowser(env, by) },
  ];
}

export async function withWatch(env) {
  const phone = { token: await startOn(env) };
  return { phone, watch: { token: await pairWatch(env, phone) } };
}

export async function overlapping(w, requests) {
  const { batch } = w.db;
  const all = Promise.withResolvers();
  let arrived = 0;
  w.db.batch = async (statements) => {
    if (++arrived === requests.length) all.resolve();
    await all.promise;
    return batch(statements);
  };
  try {
    return await Promise.all(requests.map((run) => run()));
  } finally {
    w.db.batch = batch;
  }
}
