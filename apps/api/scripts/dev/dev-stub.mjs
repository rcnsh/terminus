import { createHash } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { installGlobals, makeBucket, makeDurableObjects, makeEnv, makeCtx, shuttlePayload } from '../../test/_stubs.mjs';
import { Trip } from '../../src/push/tripdo.ts';
import { TimelapseRecorder } from '../../src/map/timelapsedo.ts';
import { FeedGate } from '../../src/feeds/feedgate.ts';
import { ensureRecorder, inWindow, nextOpen, serviceDate } from '../../src/map/timelapse.ts';
import { ACCOUNT_TTL, SESSION_COOKIE as DEV_COOKIE, openSession, sessionCookie } from '../../src/accounts/accounts.ts';
import { API_VERSION } from '../../src/openapi.ts';
import { makeD1, makeEmail } from '../../test/_d1.mjs';
import { stubShuttle } from './stub-arrivals.mjs';
import { fakeAeRows, seedAdmin } from './stub-admin.mjs';
import { FIXED_CODES, RIDER, makeCode, makeSetup, makeTicket, riderProfile, seedCodes, setupAsked } from './stub-setups.mjs';
import { shellHashes } from '../deploy/shell.mjs';

const PORT = Number(process.env.PORT ?? 8787);
const realFetch = globalThis.fetch;
const realNow = Date.now.bind(Date);
let frozenAt = null;
let skipMs = process.env.STUB_NOW ? Date.parse(process.env.STUB_NOW) - realNow() : 0;
if (Number.isNaN(skipMs)) throw new Error('STUB_NOW must be an ISO time, such as 2026-10-07T13:30:00Z');
const stubNow = () => (frozenAt ?? realNow()) + skipMs;
const DEMO_ADMIN = process.env.STUB_ADMIN !== 'empty';
let running = (_svc) => true;
let labDay = 'Monday';

const graph = (await import('../../data/stops.json', { with: { type: 'json' } })).default;
const servingStop = new Map();
for (const [svc, seq] of Object.entries(graph.routes))
  for (const code of new Set(seq)) servingStop.set(code, [...(servingStop.get(code) ?? []), svc]);

const pub = (await import('../../data/public.json', { with: { type: 'json' } })).default;
const ltaToGraph = new Map([...Object.entries(pub.merged), ...pub.stops.map((s) => [s.code, s.code])]);
const publicAt = (ltaCode) => {
  const code = ltaToGraph.get(ltaCode);
  return Object.entries(pub.routes)
    .filter(([, seq]) => seq.includes(code))
    .map(([key]) => pub.public[key]);
};
const shapes = (await import('../../data/shapes.json', { with: { type: 'json' } })).default.routes;

function fakeBuses(svc) {
  const shape = shapes[svc];
  if (!shape || !running(svc)) return [];
  const t = Math.floor(stubNow() / 18_000) * 18_000;
  const pts = shape.line;
  const seg = pts.slice(1).map((p, i) => Math.hypot((p[0] - pts[i][0]) * 111_320, (p[1] - pts[i][1]) * 110_540));
  const total = seg.reduce((a, b) => a + b, 0);
  return [0, 1, 2].map((n) => {
    let at = ((t / 1000) * 5.5 + (n * total) / 3) % total;
    let i = 0;
    while (i < seg.length - 1 && at > seg[i]) at -= seg[i++];
    const k = seg[i] ? at / seg[i] : 0;
    const [a, b] = [pts[i], pts[i + 1]];
    const heading = (Math.atan2((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180), b[1] - a[1]) * 180) / Math.PI;
    return {
      vehplate: `PD${100 + n}${svc}`,
      lat: a[1] + (b[1] - a[1]) * k,
      lng: a[0] + (b[0] - a[0]) * k,
      speed: n === 2 ? 0 : 20,
      direction: (heading + 360) % 360,
      loadInfo: { capacity: 88, ridership: [12, 50, 84][n] },
    };
  });
}
const feedCalls = { arrivals: {}, buses: {}, lta: {} };
const countFeed = (kind, of) => (feedCalls[kind][of] = (feedCalls[kind][of] ?? 0) + 1);
async function feed(input, init = {}) {
  const url = String(typeof input === 'string' ? input : input.url);
  if (url.includes('get-access-token')) {
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const jwt = `${b64({ alg: 'none' })}.${b64({ exp: Math.floor(realNow() / 1000) + 86400 })}.sig`;
    return Response.json({ code: '00000', msg: '', data: { token: jwt, userid: 'DEV', domain: 'PUBLIC', username: 'dev' } });
  }
  if (url.endsWith('/active-bus')) {
    const svc = JSON.parse(init.body ?? '{}').route_code;
    countFeed('buses', svc);
    return Response.json({ code: '00000', msg: '', data: { ActiveBusCount: 3, TimeStamp: '', activebus: fakeBuses(svc) } });
  }
  if (url.startsWith('https://datamall2.mytransport.sg/')) {
    const ltaCode = new URL(url).searchParams.get('BusStopCode') ?? '';
    countFeed('lta', ltaCode);
    const nowMin = stubNow() / 60_000;
    const Services = publicAt(ltaCode).map((p, i) => {
      const offset = (p.svc.charCodeAt(0) * 3 + i * 4) % 10;
      const eta = Math.max(1, Math.round((((offset - nowMin) % 10) + 10) % 10) + 1);
      const bus = (n, monitored) => ({
        OriginCode: p.origin,
        DestinationCode: p.dest,
        EstimatedArrival: new Date(stubNow() + (eta + n * 10) * 60_000).toISOString(),
        Monitored: monitored ? 1 : 0,
        Latitude: monitored ? '1.2966' : '0.0',
        Longitude: monitored ? '103.7724' : '0.0',
        VisitNumber: '1',
        Load: ['SEA', 'SDA', 'LSD'][(eta + n) % 3],
        Feature: 'WAB',
        Type: 'DD',
      });
      return { ServiceNo: p.svc, Operator: p.operator, NextBus: bus(0, true), NextBus2: bus(1, true), NextBus3: bus(2, false) };
    });
    return Response.json({
      'odata.metadata': 'https://datamall2.mytransport.sg/ltaodataservice/v3/BusArrival',
      BusStopCode: ltaCode,
      Services,
    });
  }
  if (url.includes('bus-proxy')) {
    const stop = JSON.parse(init.body ?? '{}').busstopname;
    countFeed('arrivals', stop);
    const now = stubNow();
    const shuttles = (servingStop.get(stop) ?? []).filter((svc) => running(svc)).map((svc, i) => stubShuttle(svc, i, now));
    return Response.json(shuttlePayload(shuttles));
  }
  if (url.includes('/analytics_engine/sql')) return Response.json({ data: fakeAeRows(String(init.body ?? ''), stubNow()) ?? [] });
  const mod = /api\.nusmods\.com\/v2\/[^/]+\/modules\/([^.]+)\.json/.exec(url);
  if (mod) {
    if (mod[1] === 'XX9999') return new Response('not found', { status: 404 });
    if (mod[1] === 'DOWN1000') return new Response('bad gateway', { status: 502 });
    const lesson = (lessonType, day, startTime, venue) => ({
      lessonType,
      classNo: '1',
      day,
      startTime,
      endTime: String(Number(startTime) + 200).padStart(4, '0'),
      venue,
      weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
    });
    const timetable = [
      lesson('Laboratory', labDay, '1000', 'COM3-0120'),
      lesson('Tutorial', 'Tuesday', '1400', 'E-Learn_C'),
      lesson('Lecture', 'Wednesday', '0900', mod[1].startsWith('GMS') ? 'DUKE-04-18' : 'LT19'),
      { ...lesson('Seminar-Style Module Class', 'Thursday', '1100', 'E-Hybrid_B'), weeks: [3, 4, 5] },
    ];
    if (mod[1] === 'TBA1000') {
      timetable[0].venue = 'TBA';
      timetable[1].weeks = [1, 3, 5, 7, 9, 11, 13];
      timetable[2].venue = '';
    }
    if (mod[1] === 'BIG1000')
      timetable.push(
        ...Array.from({ length: 120 }, (_, i) => ({
          ...lesson('Workshop', 'Friday', String(800 + Math.floor(i / 12) * 100 + (i % 12) * 5).padStart(4, '0'), 'LT19'),
          weeks: [1 + (i % 13)],
        })),
      );
    return Response.json({ semesterData: [1, 2, 3, 4].map((semester) => ({ semester, timetable })) });
  }
  const res = await realFetch(input, init);
  if (url.startsWith('https://fcm.googleapis.com/') && typeof init?.body === 'string')
    console.log(`push: FCM ${res.status}`, JSON.parse(init.body).message?.data ?? '');
  else if (init?.headers && new Headers(init.headers).get('content-encoding') === 'aes128gcm')
    console.log(`push: web ${res.status} ${new URL(url).host}`);
  return res;
}

const edgeCache = installGlobals(feed);
Date.now = stubNow;

const { default: worker, GRAPH } = await import('../../src/index.ts');
const { inService } = await import('../../src/answer/hours.ts');
const serviceHours = GRAPH.serviceHours;
const realHours = (on) => {
  GRAPH.serviceHours = on ? serviceHours : {};
  running = on ? (svc) => inService(GRAPH, svc, stubNow()) : (_svc) => true;
};
realHours(process.env.STUB_HOURS === 'real');

const db = makeD1();
const classIn = (inMin) => {
  const at = new Date(stubNow() + 8 * 3_600_000 + inMin * 60_000);
  const min = at.getUTCHours() * 60 + at.getUTCMinutes();
  return { day: at.getUTCDay(), arriveByMin: min, endMin: Math.min(1439, min + 60), to: 'UTOWN', label: 'GEA1000 @ UTown', venue: '' };
};
const profile = {
  home: { stops: ['PGP'] },
  gapHours: 2,
  dayStartMin: 0,
  dayEndMin: 1439,
  trips: [],
  manual: [classIn(Number(process.env.CLASS_IN_MIN ?? 50))],
  places: [
    { key: 'mrt', label: 'KR MRT', to: 'KR-MRT' },
    { key: 'utown', label: 'UTown', to: 'UTOWN' },
    { key: 'gym', label: 'Gym', to: 'UHALL' },
  ],
  share: null,
  term: null,
};
await seedCodes(db, riderProfile(db, profile), stubNow());

const WEB = new URL('../../../web/public/', import.meta.url).pathname;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};
const ASSETS = {
  async fetch(req) {
    let p;
    try {
      p = decodeURIComponent(new URL(req.url).pathname);
    } catch {
      return new Response('not found', { status: 404 });
    }
    let file = path.join(WEB, p);
    if (!file.startsWith(WEB)) return new Response('not found', { status: 404 });
    try {
      if ((await stat(file)).isDirectory()) {
        if (!p.endsWith('/')) return Response.redirect(new URL(p + '/' + new URL(req.url).search, req.url), 307);
        file = path.join(file, 'index.html');
      }
      const body = await readFile(file);
      const headers = { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' };
      if (path.extname(file) === '.html') headers.etag = `"${createHash('sha256').update(body).digest('hex').slice(0, 32)}"`;
      return new Response(body, { headers });
    } catch {
      return new Response('not found', { status: 404 });
    }
  },
};

const MAP_DIR = new URL('../../../../dev/map/', import.meta.url).pathname;
const FILES = makeBucket(async (key) => {
  if (key === 'latest.json') return new TextEncoder().encode(JSON.stringify({ version: API_VERSION }));
  if (!key.startsWith('map/')) return null;
  const file = path.join(MAP_DIR, key.slice(4));
  if (!file.startsWith(MAP_DIR)) return null;
  return readFile(file).catch(() => null);
});

const FCM = await readFile(new URL('../../../../.private/fcm-service-account.json', import.meta.url), 'utf8').catch(() => undefined);
let env;
const TRIPS = makeDurableObjects(Trip, () => env);
const TIMELAPSE = makeDurableObjects(TimelapseRecorder, () => env);
const FEED_GATE = makeDurableObjects(FeedGate);
function forgetFeeds() {
  edgeCache._store.clear();
  FEED_GATE.instances.clear();
}
const vapid = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const VAPID = JSON.stringify(await crypto.subtle.exportKey('jwk', vapid.privateKey));
env = {
  ...makeEnv(),
  LTA_ACCOUNT_KEY: 'dev',
  DB: db,
  EMAIL: makeEmail(),
  EMAIL_FROM: 'login@example.test',
  ASSETS,
  FILES,
  HEALTH_TOKEN: 'dev',
  TRIPS,
  TIMELAPSE,
  FEED_GATE,
  TIMELAPSE_ENABLED: 'on',
  VAPID_PRIVATE_KEY: VAPID,
  WEB_ANALYTICS_TOKEN: process.env.WEB_ANALYTICS_TOKEN,
  ...(FCM ? { FCM_SERVICE_ACCOUNT: FCM } : {}),
  ...(DEMO_ADMIN ? { ANALYTICS_TOKEN: 'dev', CF_ACCOUNT_ID: 'dev' } : {}),
};
if (DEMO_ADMIN) await seedAdmin({ db, kv: env.KV, nowMs: stubNow() });
console.log(FCM ? 'push: on (Firebase project from .private/)' : 'push: off (no .private/fcm-service-account.json)');
setInterval(() => {
  const due = [...TRIPS.alarms.values()].filter((at) => at <= stubNow()).length;
  if (due) console.log(`trips: ${due} alarm(s) due`);
  TRIPS.fireDue(stubNow()).catch((e) => console.error('trip alarm', e));
}, 5_000);
setInterval(() => TIMELAPSE.fireDue(stubNow()).catch((e) => console.error('timelapse alarm', e)), 1_000);
const startTimelapse = () => ensureRecorder(env, stubNow()).catch((e) => console.error('timelapse start', e));
setInterval(startTimelapse, 60_000);
startTimelapse();

async function fastForward(minutes) {
  if (!inWindow(stubNow())) skipMs += nextOpen(stubNow()) - stubNow();
  await env.KV.put('config:timelapse', serviceDate(stubNow()));
  await ensureRecorder(env, stubNow());
  const until = stubNow() + minutes * 60_000;
  let polls = 0;
  for (;;) {
    const due = [...TIMELAPSE.alarms.values()];
    const next = Math.min(...due);
    if (!due.length || next > until) break;
    if (next > stubNow()) skipMs += next - stubNow();
    await TIMELAPSE.fireDue(stubNow());
    polls++;
  }
  if (until > stubNow()) skipMs += until - stubNow();
  await ensureRecorder(env, stubNow());
  return polls;
}

const devCookie = (cookie) => cookie.replace(`${DEV_COOKIE}=`, 'tm_dev=').replace(/; Secure/i, '');

async function serve(req, res) {
  const body = ['GET', 'HEAD'].includes(req.method)
    ? undefined
    : await new Promise((r) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => r(Buffer.concat(chunks)));
      });
  const say = (status, reply, indent) => {
    const text = typeof reply === 'string';
    res.writeHead(status, { 'content-type': text ? 'text/plain' : 'application/json' });
    res.end(text ? reply : JSON.stringify(reply, null, indent));
  };
  if (req.method === 'GET' && req.url === '/__stub/trips') {
    const out = [...TRIPS.instances.entries()].map(([id, o]) => ({
      id,
      alarm: TRIPS.alarms.has(id) ? new Date(TRIPS.alarms.get(id)).toISOString() : null,
      storage: Object.fromEntries(o.storage._map.entries()),
    }));
    return say(200, out, 1);
  }
  if (req.method === 'GET' && req.url === '/__stub/feeds') {
    return say(200, feedCalls);
  }
  if (req.method === 'GET' && req.url === '/__stub/push') {
    const rows = db._db.prepare('SELECT name, push_token FROM sessions WHERE push_token IS NOT NULL').all();
    return say(
      200,
      rows.map((r) => ({ name: r.name, token: `${r.push_token.slice(0, 8)}…` })),
    );
  }
  const stubUrl = new URL(req.url, 'http://x');
  const rider = () => riderProfile(db, profile);
  if (req.method === 'GET' && stubUrl.pathname === '/__stub/session') {
    let token;
    if (stubUrl.searchParams.has('devices')) {
      stubUrl.searchParams.set('platform', 'web');
      const asked = setupAsked(stubUrl.searchParams);
      if (asked.error) return say(400, asked.error);
      ({ token } = await makeSetup(db, asked, rider(), stubNow()));
    } else {
      rider();
      token = await openSession(db, RIDER, 'web', null, stubNow());
    }
    res.writeHead(303, { location: '/app/', 'set-cookie': devCookie(sessionCookie(token, ACCOUNT_TTL.webSessionMs / 1000)) });
    return res.end();
  }
  const makes = { '/__stub/session': makeSetup, '/__stub/pair-code': makeCode, '/__stub/restore-ticket': makeTicket }[stubUrl.pathname];
  if (req.method === 'POST' && makes && (makes !== makeSetup || stubUrl.searchParams.has('devices'))) {
    const asked = setupAsked(stubUrl.searchParams);
    if (asked.error) return say(400, asked.error);
    const made = await makes(db, asked, rider(), stubNow());
    if (!made) return say(400, 'only a phone can keep a restore ticket\n');
    return say(200, makes === makeSetup ? { token: made.token } : makes === makeCode ? { code: made } : { ticket: made });
  }
  if (req.method === 'POST' && req.url === '/__stub/session') {
    rider();
    const token = await openSession(db, RIDER, 'device', 'Stub device', stubNow(), { platform: null, client: null });
    return say(200, { token });
  }
  if (req.method === 'POST' && req.url.startsWith('/__stub/timelapse')) {
    const minutes = Number(new URL(req.url, 'http://x').searchParams.get('minutes') ?? 60);
    const polls = await fastForward(minutes);
    return say(200, `recorded ${minutes} min (${polls} polls); now ${new Date(stubNow()).toISOString()}\n`);
  }
  if (req.method === 'POST' && req.url.startsWith('/__stub/hours')) {
    realHours(new URL(req.url, 'http://x').searchParams.get('real') === '1');
    forgetFeeds();
    return say(200, 'ok\n');
  }
  if (req.method === 'POST' && req.url === '/__stub/reset') {
    skipMs = process.env.STUB_NOW ? Date.parse(process.env.STUB_NOW) - realNow() : 0;
    frozenAt = null;
    labDay = 'Monday';
    realHours(process.env.STUB_HOURS === 'real');
    forgetFeeds();
    await seedCodes(db, rider(), stubNow());
    return say(200, `now ${new Date(stubNow()).toISOString()}\n`);
  }
  if (req.method === 'POST' && req.url.startsWith('/__stub/class')) {
    const inMin = Number(new URL(req.url, 'http://x').searchParams.get('in') ?? 50);
    const saved = { ...rider(), manual: [classIn(inMin)] };
    db._db.prepare('UPDATE profiles SET json = ? WHERE user_id = ?').run(JSON.stringify(saved), RIDER);
    db._db
      .prepare("UPDATE profiles SET json = json_set(json, '$.manual', json(?)) WHERE user_id LIKE 'stub-%'")
      .run(JSON.stringify(saved.manual));
    return say(200, `class at ${saved.manual[0].arriveByMin} min past midnight\n`);
  }
  if (req.method === 'POST' && stubUrl.pathname === '/__stub/nusmods') {
    labDay = stubUrl.searchParams.get('moved') === '1' ? 'Friday' : 'Monday';
    return say(200, `labs on ${labDay}\n`);
  }
  if (req.method === 'POST' && req.url.startsWith('/__stub/skip')) {
    const min = Number(new URL(req.url, 'http://x').searchParams.get('min') ?? 0);
    if (!Number.isFinite(min)) {
      return say(400, 'min must be a number of minutes\n');
    }
    skipMs += min * 60_000;
    return say(200, `now ${new Date(stubNow()).toISOString()}\n`);
  }
  if (req.method === 'POST' && req.url.startsWith('/__stub/at')) {
    const at = Date.parse(new URL(req.url, 'http://x').searchParams.get('t') ?? '');
    if (Number.isNaN(at)) {
      return say(400, 't must be an ISO time, such as 2026-10-07T13:30:00Z\n');
    }
    skipMs = at - (frozenAt ?? realNow());
    forgetFeeds();
    return say(200, `now ${new Date(stubNow()).toISOString()}\n`);
  }
  if (req.method === 'POST' && (req.url === '/__stub/freeze' || req.url === '/__stub/thaw')) {
    frozenAt = req.url.endsWith('freeze') ? realNow() : null;
    return say(200, frozenAt ? `frozen at ${new Date(frozenAt).toISOString()}\n` : 'running\n');
  }
  const headers = { ...req.headers };
  if (headers.cookie) headers.cookie = headers.cookie.replace(/(^|;\s*)tm_dev=/, `$1${DEV_COOKIE}=`);
  const request = new Request(`http://localhost:${PORT}${req.url}`, { method: req.method, headers, body });
  const ctx = makeCtx();
  if (/^\/(app\/|sw\.js)$/.test(new URL(request.url).pathname)) env.SHELL_HASHES = shellHashes();
  const out = await worker.fetch(request, env, ctx);
  await ctx.settle();
  const outHeaders = Object.fromEntries(out.headers);
  const cookies = out.headers.getSetCookie();
  if (cookies.length) outHeaders['set-cookie'] = cookies.map(devCookie);
  outHeaders.date = new Date(stubNow()).toUTCString();
  res.writeHead(out.status, outHeaders);
  res.end(Buffer.from(await out.arrayBuffer()));
}

const HOSTS = process.env.STUB_HOST ? [process.env.STUB_HOST] : ['127.0.0.1', '::1'];
const listen = (server, port, ready) => {
  let up = 0;
  for (const host of HOSTS) {
    const s = server();
    s.on('error', (err) => {
      if (host === '::1' && HOSTS.length > 1 && err.code === 'EADDRNOTAVAIL') return;
      throw err;
    });
    s.listen(port, host, () => up++ || ready());
  }
};
const where = process.env.STUB_HOST ? ` (listening on ${process.env.STUB_HOST}, open to the network)` : '';
listen(
  () => http.createServer({ keepAliveTimeout: 120_000 }, serve),
  PORT,
  () =>
    console.log(
      `dev API with fake buses on http://localhost:${PORT}${where} (sign a browser in at /__stub/session; pairing codes ${FIXED_CODES.map(({ code, devices }) => (devices === 'one' ? code : `${code} (${devices})`)).join(', ')})`,
    ),
);
if (process.env.STUB_TLS) {
  const tls = process.env.STUB_TLS;
  const [key, cert] = await Promise.all([readFile(path.join(tls, 'localhost.key')), readFile(path.join(tls, 'localhost.pem'))]);
  listen(
    () => https.createServer({ key, cert }, serve),
    PORT + 1,
    () => console.log(`and over HTTPS on https://localhost:${PORT + 1}`),
  );
}
