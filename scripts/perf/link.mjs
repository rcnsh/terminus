#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { X509Certificate, createHash, randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import http2 from 'node:http2';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { atEdge, parseHeaderRules } from './edge.mjs';
import { profileNamed } from './profiles.mjs';
import { Lane, ShapedSocket, Turns, realClock } from './shape.mjs';

const TCP_AND_TLS_ROUND_TRIPS = 2;
const TCP_ROUND_TRIPS = 1;
const FRAME_BYTES = 16_384;
const LOOPBACK = /^(127\.0\.0\.1|\[::1\]|localhost):(\d+)$/;
const HEADERS_FILE = new URL('../../apps/web/public/_headers', import.meta.url);
const NOT_FORWARDED = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'http2-settings']);

export function makeCertificate() {
  const dir = mkdtempSync(join(tmpdir(), 'perf-link-'));
  try {
    const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
    const args = 'req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 -subj /CN=localhost';
    execFileSync('openssl', [...args.split(' '), '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', key, '-out', cert], {
      stdio: 'ignore',
    });
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function spkiOf(cert) {
  const spki = new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(spki).digest('base64');
}

const forwarded = (headers) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !name.startsWith(':') && !NOT_FORWARDED.has(name)));

const headerBytes = (headers) => Object.entries(headers).reduce((sum, [name, value]) => sum + name.length + String(value).length + 4, 0);

function readAll(stream) {
  return new Promise((done, fail) => {
    const chunks = [];
    stream.on('data', (chunk) => chunks.push(chunk));
    stream.on('end', () => done(Buffer.concat(chunks)));
    stream.on('error', fail);
    stream.on('close', () => fail(new Error('closed early')));
  });
}

function sendInTurns(turns, out, { status, headers, body }) {
  const sendFrom = (at) =>
    turns.take(() => {
      if (out.destroyed || out.closed) return;
      if (at === 0 && out.respond) out.respond({ ':status': status, ...headers });
      else if (at === 0) out.writeHead(status, headers);
      if (out.writableEnded) return;
      const next = at + FRAME_BYTES;
      if (next >= body.length) out.end(body.subarray(at));
      else out.write(body.subarray(at, next), () => sendFrom(next));
    });
  sendFrom(0);
}

const wasCutShort = (out) => !out.headersSent || !out.writableEnded || Boolean(out.rstCode);

export function loopbackTarget(target) {
  const [, host, port] = LOOPBACK.exec(target) ?? [];
  if (!port) throw new Error(`target ${target}: use 127.0.0.1, [::1] or localhost, and a port`);
  return { host: host.replace(/^\[|\]$/g, ''), port };
}

export function createLink({
  profile,
  target,
  tls = null,
  edge = true,
  realDates = false,
  workerClockMs = 0,
  log = () => {},
  clock = realClock,
  agent = new http.Agent({ keepAlive: true }),
}) {
  const { rttMs, downBitsPerSecond, upBitsPerSecond } = profile;
  const { host: targetHost, port: targetPort } = loopbackTarget(target);
  const targetOrigin = `http://localhost:${targetPort}`;
  const up = new Lane({ bitsPerSecond: upBitsPerSecond, delayMs: rttMs / 2, clock });
  const down = new Lane({ bitsPerSecond: downBitsPerSecond, delayMs: rttMs / 2, clock });
  const rules = parseHeaderRules(readFileSync(HEADERS_FILE, 'utf8'));
  const ticketKeys = randomBytes(48);
  const live = new Set();
  let run = null;
  let connections = 0;
  let open = 0;
  let since = { connections: 0, requests: 0, failed: [], upBytes: 0, downBytes: 0 };

  const write = (type, fields) => log({ type, time: new Date().toISOString(), run, ...fields });

  const ask = (req, body) =>
    new Promise((done, fail) => {
      const headers = { ...forwarded(req.headers), host: req.headers.host ?? req.headers[':authority'] ?? target };
      if (body.length) headers['content-length'] = body.length;
      const upstream = http.request(
        { host: targetHost, port: targetPort, method: req.method, path: req.url, headers, agent },
        async (res) => {
          try {
            done({ status: res.statusCode, headers: forwarded(res.headers), body: await readAll(res) });
          } catch (err) {
            fail(err);
          }
        },
      );
      upstream.on('error', fail);
      upstream.end(body);
    });

  const atThisAddress = (req, answer) => {
    const origin = `${tls ? 'https' : 'http'}://${req.headers.host ?? req.headers[':authority']}`;
    const headers = { ...answer.headers };
    if (headers.location) headers.location = headers.location.replace(targetOrigin, origin);
    if (!answer.body.includes(targetOrigin)) return { ...answer, headers };
    return { ...answer, headers, body: Buffer.from(answer.body.toString('utf8').replaceAll(targetOrigin, origin)) };
  };

  const workerClock = Buffer.from(`{ const real = Date.now.bind(Date); Date.now = () => real() + ${workerClockMs}; }\n`);
  const onWorkerClock = (req, answer) =>
    workerClockMs && req.url === '/sw.js' && answer.status === 200
      ? { ...answer, body: Buffer.concat([workerClock, answer.body]) }
      : answer;

  const dated = (headers) =>
    realDates && !/no-store/.test(headers['cache-control'] ?? '') ? { ...headers, date: new Date().toUTCString() } : headers;

  async function handle(connection, req, res) {
    const out = req.method === 'HEAD' ? res : (res.stream ?? res);
    const startedAt = clock.now();
    const reused = connection.requests > 0;
    connection.requests++;
    open++;
    since.requests++;
    const entry = { connection: connection.id, reused, method: req.method, path: req.url, run };
    let ttfbMs = null;
    let durationMs = null;
    res.on('finish', () => (durationMs = clock.now() - startedAt));
    res.on('close', () => {
      open--;
      const ended = durationMs ?? clock.now() - startedAt;
      write('request', { ...entry, ttfbMs, durationMs: ended, aborted: durationMs === null || wasCutShort(out) });
    });
    try {
      const sent = await readAll(req);
      entry.requestBytes = headerBytes(req.headers) + sent.length;
      const answer = onWorkerClock(req, atThisAddress(req, await ask(req, sent)));
      const facts = { method: req.method, path: req.url.split('?')[0], requestHeaders: req.headers, rules };
      const reply = edge ? atEdge({ ...facts, ...answer }) : answer;
      ttfbMs = clock.now() - startedAt;
      Object.assign(entry, {
        status: reply.status,
        bodyBytes: answer.body.length,
        responseBytes: headerBytes(reply.headers) + reply.body.length,
      });
      if (res.destroyed) return;
      if (reply.status >= 400) since.failed.push({ status: reply.status, path: facts.path });
      const headers = { ...dated(reply.headers) };
      if (![204, 304].includes(reply.status) && req.method !== 'HEAD') headers['content-length'] = reply.body.length;
      sendInTurns(connection.turns, out, { ...reply, headers });
    } catch (err) {
      entry.error = err.message;
      if (req.aborted || out.destroyed || out.closed || res.headersSent) return;
      since.failed.push({ status: 502, path: req.url.split('?')[0] });
      res.writeHead(502);
      res.end();
    }
  }

  const server = net.createServer({ allowHalfOpen: true, noDelay: true }, (raw) => {
    const connection = { id: ++connections, requests: 0 };
    since.connections++;
    const socket = new ShapedSocket(raw, { up, down, handshakeMs: rttMs * (tls ? TCP_ROUND_TRIPS : TCP_AND_TLS_ROUND_TRIPS) });
    connection.turns = new Turns(socket);
    live.add(socket);
    write('connect', { connection: connection.id });
    socket.on('error', () => {});
    socket.on('close', () => {
      live.delete(socket);
      write('disconnect', { connection: connection.id, requests: connection.requests });
    });
    const onRequest = (req, res) => handle(connection, req, res);
    const inner = tls
      ? http2.createSecureServer({ ...tls, allowHTTP1: true, ticketKeys }, onRequest)
      : http.createServer({ keepAliveTimeout: 0, requestTimeout: 0, headersTimeout: 0 }, onRequest);
    inner.on('sessionError', () => {});
    inner.on('tlsClientError', () => {});
    inner.emit('connection', socket);
  });

  const counts = () => ({
    open,
    connections: since.connections,
    requests: since.requests,
    failed: [...since.failed],
    upBytes: up.bytes - since.upBytes,
    downBytes: down.bytes - since.downBytes,
  });

  const mark = (name) => {
    const ended = counts();
    write('mark', { next: name, ...ended });
    since = { connections: 0, requests: 0, failed: [], upBytes: up.bytes, downBytes: down.bytes };
    run = name;
    return ended;
  };

  const drop = () => {
    for (const socket of live) socket.destroy();
  };

  return {
    server,
    mark,
    counts,
    drop,
    close() {
      drop();
      agent.destroy();
      return new Promise((done) => server.close(done));
    },
  };
}

function controlServer(link, ready) {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://control');
    const answers = {
      'GET /': () => ready,
      'GET /counts': () => link.counts(),
      'POST /mark': () => link.mark(url.searchParams.get('run')),
      'POST /drop': () => (link.drop(), {}),
    };
    const answer = answers[`${req.method} ${url.pathname}`];
    res.writeHead(answer ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(answer ? answer() : { error: 'not found' }));
  });
}

const controlAt = (where) => (/^\d+$/.test(where) ? { port: Number(where), host: '127.0.0.1' } : { path: where });

function main() {
  const { values: o } = parseArgs({
    options: {
      profile: { type: 'string' },
      listen: { type: 'string' },
      target: { type: 'string' },
      tls: { type: 'boolean', default: false },
      log: { type: 'string' },
      control: { type: 'string' },
      raw: { type: 'boolean', default: false },
      'real-dates': { type: 'boolean', default: false },
      'worker-clock': { type: 'string', default: '0' },
    },
  });
  if (!o.profile || !o.listen || !o.target || !o.log) {
    console.error(
      'usage: link.mjs --profile <wifi|slow4g> --listen <port> --target 127.0.0.1:<port> --log <file.jsonl> [--tls] [--control <port or socket path>] [--raw] [--real-dates] [--worker-clock <ms>]',
    );
    process.exit(1);
  }
  const file = resolve(o.log);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '');
  const tls = o.tls ? makeCertificate() : null;
  const link = createLink({
    profile: profileNamed(o.profile),
    target: o.target,
    tls,
    edge: !o.raw,
    realDates: o['real-dates'],
    workerClockMs: Number(o['worker-clock']),
    log: (entry) => appendFileSync(file, `${JSON.stringify(entry)}\n`),
  });
  const ready = {
    ready: true,
    profile: o.profile,
    url: `${tls ? 'https' : 'http'}://localhost:${o.listen}`,
    log: file,
    ...(tls ? { spki: spkiOf(tls.cert) } : {}),
  };
  const say = () => console.log(JSON.stringify(ready));
  const control = o.control ? controlServer(link, ready) : null;
  link.server.listen(Number(o.listen), '127.0.0.1', () => (control ? control.listen(controlAt(o.control), say) : say()));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
