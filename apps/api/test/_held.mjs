import { FROZEN_NOW, installGlobals, makeCtx, makeFetch } from './_stubs.mjs';
import { BASE } from './_caller.mjs';
import worker from '../src/index.ts';

export const at = (ms) => installGlobals(makeFetch(), FROZEN_NOW + ms);

export function open(w, path, { body, form, ip = '10.9.0.1', headers = {} }) {
  const sent = new TextEncoder().encode(form ? new URLSearchParams(form).toString() : JSON.stringify(body));
  let finish;
  const stream = new ReadableStream({
    start: (c) => {
      c.enqueue(sent.subarray(0, 1));
      finish = () => {
        c.enqueue(sent.subarray(1));
        c.close();
      };
    },
  });
  const ctx = makeCtx();
  const req = new Request(BASE + path, {
    method: 'POST',
    duplex: 'half',
    body: stream,
    headers: { 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json', 'cf-connecting-ip': ip, ...headers },
  });
  const reply = worker.fetch(req, w.env, ctx);
  const done = reply.then(async (res) => (await ctx.settle(), res));
  return { finish, reply, done };
}
