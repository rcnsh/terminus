import test from 'node:test';
import assert from 'node:assert/strict';

import { makeCtx } from './_stubs.mjs';
import { world } from './_form.mjs';
import { BASE, cookieOf, naming, userOf } from './_caller.mjs';
import worker from '../src/index.ts';

function tripWorld() {
  const w = world();
  const cleared = [];
  w.env.TRIPS = {
    idFromName: (id) => id,
    get: (id) => ({
      fetch: async (url) => {
        if (new URL(url).pathname === '/clear') cleared.push(id);
        return Response.json({});
      },
    }),
  };
  return { ...w, cleared };
}

function holding(db, held) {
  const { prepare } = db;
  const reached = Promise.withResolvers();
  const go = Promise.withResolvers();
  const slow = (stmt) => ({
    bind: (...values) => slow(stmt.bind(...values)),
    run: async () => {
      reached.resolve();
      await go.promise;
      return stmt.run();
    },
  });
  db.prepare = (sql) => (sql.includes(held) ? slow(prepare.call(db, sql)) : prepare.call(db, sql));
  return { reached: reached.promise, go: go.resolve };
}

async function abandon(w, { reached, go }, { method, path, cookie }) {
  const ctx = makeCtx();
  const headers = {
    'cf-connecting-ip': '10.0.0.1',
    cookie,
  };
  const reply = worker.fetch(new Request(BASE + path, { method, headers: await naming(w.env, headers) }), w.env, ctx);
  await reached;
  let over = false;
  const rest = ctx.settle().then(() => (over = true));
  assert.equal((await w.get('/api/status.json')).status, 200);
  assert.equal(over, false, 'the runtime is told that there is more to do');
  go();
  await rest;
  return reply;
}

test('deleting an account: its trip is cleared, whether or not anyone waits for the reply', async () => {
  const w = tripWorld();
  const cookie = cookieOf(await w.post('/api/auth/anon/web', {}));
  const id = await userOf(w.env, cookie);
  await abandon(w, holding(w.env.DB, 'DELETE FROM users'), { method: 'DELETE', path: '/api/me', cookie });
  assert.deepEqual([w.cleared, w.row('SELECT 1 FROM users WHERE id = ?', id)], [[id], undefined]);
});
