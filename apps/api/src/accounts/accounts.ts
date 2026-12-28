import type { DayRecord } from '../answer/trip.ts';
import { dayFromRow } from '../answer/triprow.ts';
import { exportOutcomes } from './outcomes.ts';
import type { Env } from '../types.ts';
import { DEVICE_IDLE_MS } from '../ops/sweeps.ts';
import { mailName } from '../site/site.ts';
import { isBeta, linkOrigin } from '../origin.ts';
import { m } from '../i18n.ts';
import { TTL } from '../config.ts';
import { shortDigest } from '../http.ts';
import { onlyCookie } from '../cookies.ts';
import { kvMemo } from '../memo.ts';
import { inBackground } from '../timing.ts';
import { within } from '../within.ts';
import { evenIfAbandoned, outliveRequest } from '../afterwards.ts';
import { COPIES_COLUMN, carryCopies, copied, copiesOn } from '../kvcopies.ts';
import { holdsCalendar } from '../timetable/calendarsync.ts';
import { sgtDate } from '../timetable/calendar.ts';
import { PROFILE_LIMITS } from '../timetable/profile.ts';
import { fromStored, wellFormed } from '../text.ts';
import { compareNums } from '../feeds/appversion.ts';
import { b64url } from '../push/webpush.ts';
import {
  type Asked,
  type Hashes,
  type MailShare,
  type Unsent,
  askForm,
  behindTheReply,
  noteRefused,
  noteSent,
  notSent,
  takeEmail,
  utcDay,
} from './mailshare.ts';

export const ACCOUNT_TTL = {
  linkMs: 15 * 60_000,
  webSessionMs: 30 * 86_400_000,
  webRenewBelowMs: 23 * 86_400_000,
  webSessionMaxMs: 180 * 86_400_000,
  pairCodeMs: 10 * 60_000,
  codeTries: 5,
  touchMs: 3_600_000,
  anonIdleMs: 60 * 86_400_000,
} as const;

export const SESSION_COOKIE = '__Host-tm_s';

const PAIR_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

export interface User {
  id: string;
  email: string | null;
}

export interface SessionInfo {
  user: User;
  kind: 'web' | 'device';
  tokenHash: string;
  paired: boolean;
  expires: number | null;
  profile?: SavedProfile | null;
  day?: DayRecord | null;
}

export interface SavedProfile {
  json: unknown;
  updated: number;
}

export function accountsConfigured(env: Env): boolean {
  return Boolean(env.DB);
}

export function newToken(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

export const hashToken = (token: string): Promise<string> => shortDigest(token, 32);
export const accountTag = (userId: string): Promise<string> => shortDigest(`account:${userId}`);
export const ACCOUNT_HEADER = 'x-terminus-account';

function newCode(alphabet: string): string {
  const under = 256 - (256 % alphabet.length);
  const out: string[] = [];
  while (out.length < 6) {
    for (const b of crypto.getRandomValues(new Uint8Array(12))) {
      if (b < under && out.length < 6) out.push(alphabet[b % alphabet.length]);
    }
  }
  return out.join('');
}

export function newPairCode(): string {
  return newCode(PAIR_ALPHABET);
}

export function newEmailCode(): string {
  return newCode('23456789');
}

export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const e = raw.trim().toLowerCase();
  if (e.length > 254) return null;
  return /^(?=.{1,64}@)[a-z0-9_%+-]+(?:\.[a-z0-9_%+-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(e) ? e : null;
}

export function inboxKey(email: string): string {
  let [local, domain] = email.split('@');
  local = local.split('+')[0];
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replaceAll('.', '');
  return `${local}@${domain}`;
}

export async function mailHashes(email: string): Promise<Hashes> {
  const [address, inbox] = await Promise.all([email, inboxKey(email)].map(hashToken));
  return { address, inbox };
}

export function normalizePairCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const c = raw.replace(/[\s-]/g, '').toUpperCase();
  return c.length === 6 && [...c].every((ch) => PAIR_ALPHABET.includes(ch)) ? c : null;
}

export type LinkOutcome = 'sent' | 'sending' | 'blocked' | 'cooldown' | 'refused';

export function valueOf<T>(read: PromiseSettledResult<T>): T {
  if (read.status === 'rejected') throw read.reason;
  return read.value;
}

export async function requestLink(
  env: Env,
  db: D1Database,
  email: string,
  origin: string,
  toApp = false,
): Promise<{ outcome: LinkOutcome; busy: boolean }> {
  const nowMs = Date.now();
  const inbox = inboxKey(email);
  const hashes = await mailHashes(email);
  const { blocked, room, known, day_left, rushed } = await askForm(env, db, email, inbox, hashes, nowMs);
  const busy = !day_left || Boolean(rushed);
  if (blocked) return { outcome: 'blocked', busy };
  if (!room) return { outcome: 'cooldown', busy };
  const send = () => sendNewLink(env, db, { email, hashes, share: known ? 'known' : 'new', origin, toApp });
  if (!known && !day_left) {
    noteRefused(env, db, 'new', nowMs);
    return { outcome: 'refused', busy };
  }
  if (!busy) return { outcome: await send(), busy };
  behindTheReply(send, (err) => console.error('sign-in email failed', sendFailure(err)));
  return { outcome: 'sending', busy };
}

interface NewLink {
  email: string;
  hashes: Hashes;
  share: MailShare;
  origin: string;
  toApp: boolean;
}

async function sendNewLink(env: Env, db: D1Database, { email, hashes, share, origin, toApp }: NewLink): Promise<LinkOutcome> {
  const token = newToken();
  const code = newEmailCode();
  const [id, code_hash] = await Promise.all([hashToken(token), hashToken(code)]);
  const asked: Asked = {
    table: 'magic_links',
    key: 'token_hash',
    id,
    hashes,
    row: { token_hash: id, email, code_hash },
    lifeMs: ACCOUNT_TTL.linkMs,
    sends: true,
  };
  const { got, at } = await takeEmail(env, db, share, asked);
  if (got === 'failed') throw new Error('the rate limiter failed');
  if (got !== 'taken') return got === 'cooldown' ? got : 'refused';
  const link = `${origin}/auth/verify?t=${token}${toApp ? '&next=app' : ''}`;
  await handOver(env, db, share, asked, at, () => sendLink(env, email, link, code, origin));
  return 'sent';
}

export function sendFailure(err: unknown): string {
  if (!(err instanceof Error)) return typeof err;
  try {
    const name = /^[A-Za-z]+$/.test(err.name) ? err.name : 'Error';
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' && /^E_[A-Z_]+$/.test(code) ? `${name} ${code}` : name;
  } catch {
    return 'Error';
  }
}

export const mail = () => import('../site/mail.ts');

export const MAIL_TIMEOUT_MS = 20_000;
export class MailTimeout extends Error {}
class LateClaim extends Error {
  name = 'LateClaim';
}

const whyUnsent = (err: unknown): Unsent => (err instanceof MailTimeout ? 'unanswered' : err instanceof LateClaim ? 'late' : 'refused');

export const LATEST_SEND_MS = 5_000;

export async function handOver(
  env: Env,
  db: D1Database,
  share: MailShare,
  asked: Asked,
  at: number,
  send: () => Promise<void>,
): Promise<void> {
  try {
    if (!env.EMAIL || !env.EMAIL_FROM) throw new Error('email sending not configured');
    const waited = Date.now() - at;
    if (waited > LATEST_SEND_MS) {
      console.error(`sign-in email not sent, its claim took ${waited} ms`);
      throw new LateClaim('claimed too long ago');
    }
    await send();
  } catch (err) {
    await notSent(db, share, asked, whyUnsent(err), at);
    throw err;
  }
  noteSent(db, asked, at);
}

export async function sendMail(env: Env, msg: EmailMessageBuilder): Promise<void> {
  if (!env.EMAIL) throw new Error('email sending not configured');
  await within(MAIL_TIMEOUT_MS, env.EMAIL.send(msg), () => new MailTimeout('email send timed out'));
}

async function sendLink(env: Env, email: string, link: string, code: string, origin: string): Promise<void> {
  const site = new URL(origin).host;
  const t = m();
  const why = t.codeWhyWeb(site);
  await sendMail(env, {
    from: { email: env.EMAIL_FROM!, name: mailName(env) },
    to: email,
    subject: t.codeSubject(code),
    text: `${t.codeIs(code)}

${t.codeTypeWeb}

${t.codeOrLinkText}
${link}

${why}`,
    html: await (await mail()).signInHtml({ origin: linkOrigin(env), beta: isBeta(env), code, link, why }),
  });
}

export async function linkEmail(db: D1Database, token: string, nowMs: number): Promise<string | null> {
  const row = await db
    .prepare('SELECT email FROM magic_links WHERE token_hash = ? AND expires >= ?')
    .bind(await hashToken(token), nowMs)
    .first<{ email: string }>();
  return row?.email ?? null;
}

export interface Redeemed {
  token: string;
  account: { id: string; email: string; json: string | null; updated: number | null };
}

export interface Folding {
  anonId: string | null;
  webSession: string | null;
  removed: (userId: string) => Promise<void>;
}
const NOTHING_TO_FOLD: Folding = { anonId: null, webSession: null, removed: async () => {} };

export async function redeemLink(db: D1Database, token: string, nowMs: number, folding = NOTHING_TO_FOLD): Promise<Redeemed | null> {
  return spendLink(db, await hashToken(token), nowMs, folding);
}

async function spendLink(db: D1Database, hash: string, nowMs: number, { anonId, webSession, removed }: Folding): Promise<Redeemed | null> {
  const row = await db
    .prepare('SELECT email FROM magic_links WHERE token_hash = ? AND expires >= ?')
    .bind(hash, nowMs)
    .first<{ email: string }>();
  if (!row) return null;
  const live: Live = { sql: 'EXISTS (SELECT 1 FROM magic_links WHERE token_hash = ? AND expires >= ?)', params: [hash, nowMs] };
  const claim = await claimEmail(db, row.email, anonId, nowMs, live);
  const token = newToken();
  const tokenHash = await hashToken(token);
  const spending = db.batch([
    ...claim.statements,
    sessionFor(db, tokenHash, row.email, 'web', null, nowMs, NO_CLIENT, live),
    ...(webSession ? movePushes(db, webSession, tokenHash) : []),
    db
      .prepare('DELETE FROM magic_links WHERE token_hash = ? AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?) RETURNING email')
      .bind(hash, tokenHash),
    db
      .prepare(
        'SELECT s.user_id AS id, p.json, p.updated FROM sessions s LEFT JOIN profiles p ON p.user_id = s.user_id WHERE s.token_hash = ?',
      )
      .bind(tokenHash),
  ]);
  const account = await evenIfAbandoned(
    spending.then(async (out) => {
      if (!out.at(-2)?.results?.length) return null;
      if (claim.removed) await removed(claim.removed);
      return { ...(out.at(-1)!.results[0] as Omit<Redeemed['account'], 'email'>), email: row.email };
    }),
  );
  return account && { token, account };
}

const PUSH_FIELDS = ['push_token', 'push_lang', 'push_alerts', 'push_h12', 'live_token', 'start_token'];

function movePushes(db: D1Database, old: string, made: string): D1PreparedStatement[] {
  const fields = PUSH_FIELDS.join(', ');
  return [
    db
      .prepare(
        `UPDATE sessions SET (${fields}) = (SELECT ${fields} FROM sessions WHERE token_hash = ?)
          WHERE token_hash = ? AND user_id = (SELECT user_id FROM sessions WHERE token_hash = ? AND kind = 'web')`,
      )
      .bind(old, made, old),
    db
      .prepare(
        `UPDATE sessions SET ${PUSH_FIELDS.map((f) => `${f} = NULL`).join(', ')}
          WHERE token_hash = ? AND kind = 'web' AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?)`,
      )
      .bind(old, made),
  ];
}

export interface Live {
  sql: string;
  params: unknown[];
}

export function whileLive(db: D1Database, sql: string, params: unknown[], live: Live): D1PreparedStatement {
  return db.prepare(sql.replace('{live}', live.sql)).bind(...params, ...live.params);
}

export function sessionFor(
  db: D1Database,
  tokenHash: string,
  email: string,
  kind: 'web' | 'device',
  name: string | null,
  nowMs: number,
  client: Client,
  live: Live,
): D1PreparedStatement {
  return whileLive(
    db,
    `INSERT INTO sessions (token_hash, user_id, kind, name, created, last_seen, expires, platform, client)
     SELECT ?, id, ?, ?, ?, ?, ?, ?, ? FROM users WHERE email = ? AND {live} RETURNING user_id`,
    [tokenHash, kind, name, nowMs, nowMs, kind === 'web' ? nowMs + ACCOUNT_TTL.webSessionMs : null, client.platform, client.client, email],
    live,
  );
}

export function userFor(db: D1Database, email: string, nowMs: number, via: 'web' | 'app', live: Live): D1PreparedStatement {
  return whileLive(
    db,
    'INSERT INTO users (id, email, created, last_seen, via) SELECT ?, ?, ?, ?, ? WHERE {live} ON CONFLICT(email) DO NOTHING',
    [crypto.randomUUID(), email, nowMs, nowMs, via],
    live,
  );
}

export function addEmailTo(
  db: D1Database,
  anonId: string,
  email: string,
  nowMs: number,
  live: Live,
  request: string | null = null,
): D1PreparedStatement[] {
  const added = 'EXISTS (SELECT 1 FROM users WHERE id = ? AND email = ?) AND {live}';
  const ofAccount = (table: 'sessions' | 'pair_codes') =>
    whileLive(db, `DELETE FROM ${table} WHERE user_id = ? AND ${added}`, [anonId, anonId, email], live);
  return [
    whileLive(db, 'UPDATE users SET email = ?, email_added = ? WHERE id = ? AND email IS NULL AND {live}', [email, nowMs, anonId], live),
    ofAccount('sessions'),
    ofAccount('pair_codes'),
    whileLive(
      db,
      `DELETE FROM login_requests WHERE email = ? AND status = 'approved' AND id IS NOT ? AND ${added}`,
      [email, request, anonId, email],
      live,
    ),
  ];
}

export class ProfileTooBig extends Error {}

const inLimit = (json: string) => new TextEncoder().encode(json).length <= PROFILE_LIMITS.bytes;

export const profileFits = (profile: unknown): boolean => inLimit(JSON.stringify(profile));

function profileText(profile: unknown): string {
  const json = JSON.stringify(profile);
  if (!inLimit(json)) throw new ProfileTooBig(`a profile is over ${PROFILE_LIMITS.bytes} bytes`);
  return json;
}

export function profileFor(db: D1Database, userId: string, profile: unknown, nowMs: number, live: Live): D1PreparedStatement {
  return whileLive(
    db,
    'INSERT INTO profiles (user_id, json, updated) SELECT ?, ?, ? WHERE {live} ON CONFLICT(user_id) DO UPDATE SET json = excluded.json, updated = MAX(excluded.updated, profiles.updated + 1)',
    [userId, profileText(profile), nowMs],
    live,
  );
}

interface Carried {
  pinnedStops: string[];
  once: { date: string; arriveByMin: number; to: string }[];
}

function carriedOf(json: unknown, nowMs: number): Carried {
  const { pinnedStops, once } = (json ?? {}) as { pinnedStops?: unknown; once?: unknown };
  const today = sgtDate(nowMs);
  return {
    pinnedStops: Array.isArray(pinnedStops) ? pinnedStops.filter((code) => typeof code === 'string') : [],
    once: Array.isArray(once) ? once.filter((o) => o?.date >= today) : [],
  };
}

const sameTrip = (a: Carried['once'][number], b: Carried['once'][number]) =>
  a.date === b.date && a.arriveByMin === b.arriveByMin && a.to === b.to;

export function withCarried(profile: unknown, other: unknown, nowMs: number): unknown {
  const own = carriedOf(profile, nowMs);
  const more = carriedOf(other, nowMs);
  const pinnedStops = [...new Set([...own.pinnedStops, ...more.pinnedStops])].slice(0, PROFILE_LIMITS.pinnedStops);
  let joined = profile as object;
  const take = (carried: Partial<Carried>) => {
    const next = { ...joined, ...carried };
    if (!profileFits(next)) return false;
    joined = next;
    return true;
  };
  if (pinnedStops.length > own.pinnedStops.length) take({ pinnedStops });
  let { once } = own;
  for (const trip of more.once) {
    if (once.length >= PROFILE_LIMITS.once) break;
    const longer = [...once, trip];
    if (!once.some((o) => sameTrip(o, trip)) && take({ once: longer })) once = longer;
  }
  return joined;
}

const PINS_JOINED = `json((SELECT json_group_array(value) FROM (
  SELECT value FROM (SELECT value, key AS place FROM json_each(profiles.json, '$.pinnedStops')
                     UNION ALL SELECT value, 1000 + key FROM json_each(excluded.json, '$.pinnedStops'))
   GROUP BY value ORDER BY MIN(place) LIMIT ${PROFILE_LIMITS.pinnedStops})))`;

const TRIPS_OF = (json: string, after: number) =>
  `SELECT CASE type WHEN 'object' THEN value END AS trip, ${after} + key AS place FROM json_each(${json}, '$.once') WHERE type = 'object'`;

const TRIPS_JOINED = `json((SELECT json_group_array(json(trip)) FROM (
  SELECT trip, MIN(place) FROM (${TRIPS_OF('profiles.json', 0)} UNION ALL ${TRIPS_OF('excluded.json', 1000)})
   WHERE trip ->> 'date' >= date(excluded.updated / 1000 + 28800, 'unixepoch')
   GROUP BY trip ->> 'date', trip ->> 'arriveByMin', trip ->> 'to' ORDER BY MIN(place) LIMIT ${PROFILE_LIMITS.once})))`;

export function carryInto(db: D1Database, userId: string, from: unknown, nowMs: number, live: Live): D1PreparedStatement[] {
  const { pinnedStops, once } = carriedOf(from, nowMs);
  const take = (carried: Partial<Carried>, joined: string) =>
    whileLive(
      db,
      `INSERT INTO profiles (user_id, json, updated) SELECT ?, ?, ? WHERE {live}
       ON CONFLICT(user_id) DO UPDATE SET json = ${joined}, updated = MAX(excluded.updated, profiles.updated + 1)
        WHERE CASE WHEN json_valid(profiles.json) THEN LENGTH(CAST(${joined} AS BLOB)) <= ${PROFILE_LIMITS.bytes} ELSE 0 END`,
      [userId, JSON.stringify(carried), nowMs],
      live,
    );
  return [
    ...(pinnedStops.length ? [take({ pinnedStops }, `json_set(profiles.json, '$.pinnedStops', ${PINS_JOINED})`)] : []),
    ...once.map((trip) => take({ once: [trip] }, `json_set(profiles.json, '$.once', ${TRIPS_JOINED})`)),
  ];
}

export function holdsOnlyCarried(json: unknown): boolean {
  const keys = json && typeof json === 'object' ? Object.keys(json) : [];
  return keys.length > 0 && keys.every((key) => key === 'pinnedStops' || key === 'once');
}

export async function claimEmail(
  db: D1Database,
  email: string,
  anonId: string | null,
  nowMs: number,
  live: Live,
): Promise<{ statements: D1PreparedStatement[]; removed?: string }> {
  const existing = await db.prepare('SELECT id, email FROM users WHERE email = ?').bind(email).first<User>();
  const anon = anonId ? await db.prepare('SELECT id FROM users WHERE id = ? AND email IS NULL').bind(anonId).first<{ id: string }>() : null;
  if (!anon) return { statements: existing ? [] : [userFor(db, email, nowMs, 'web', live)] };
  if (!existing) return { statements: addEmailTo(db, anon.id, email, nowMs, live) };
  const statements: D1PreparedStatement[] = [];
  const mine = await loadProfileJson(db, anon.id);
  const theirs = hasSetup(mine) ? await loadProfileJson(db, existing.id) : null;
  if (hasSetup(mine) && !hasSetup(theirs)) {
    if (!profileFits(mine)) return { statements };
    statements.push(profileFor(db, existing.id, withCarried(mine, theirs, nowMs), nowMs, live));
  } else {
    statements.push(...carryInto(db, existing.id, mine, nowMs, live));
  }
  statements.push(...anonymousGone(db, anon.id, existing.id, live));
  return { statements, removed: anon.id };
}

export function hasSetup(json: unknown): boolean {
  const p = json as { home?: { stops?: unknown[] } | null; trips?: unknown[]; manual?: unknown[]; places?: unknown[] } | null;
  if (!p) return false;
  return Boolean(p.home?.stops?.length || p.trips?.length || p.manual?.length || p.places?.length);
}

export function anonymousGone(db: D1Database, anonId: string, intoUserId: string, live: Live): D1PreparedStatement[] {
  return [
    whileLive(db, 'UPDATE feedback SET user_id = ? WHERE user_id = ? AND {live}', [intoUserId, anonId], live),
    whileLive(db, 'DELETE FROM users WHERE id = ? AND email IS NULL AND {live}', [anonId], live),
  ];
}

export const WRONG_CODES_PER_DAY = 20;

const WAITING_CODE =
  'SELECT token_hash, code_hash, code_tries FROM magic_links WHERE email = ? AND expires >= ? ORDER BY created DESC LIMIT 1';

export const CODES_LEFT = 'COALESCE((SELECT n FROM wrong_codes WHERE day = ? AND address = ?), 0) < ?';
export const codesLeft = (address: string, nowMs: number): unknown[] => [utcDay(nowMs), address, WRONG_CODES_PER_DAY];

export function countGuess(db: D1Database, address: string, nowMs: number, waiting: string, params: unknown[]): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO wrong_codes (day, address, n)
       SELECT ?, CASE WHEN w.code_hash IS NULL THEN '' ELSE ? END, CASE WHEN w.code_hash = ? THEN 0 ELSE 1 END
         FROM (SELECT 1) LEFT JOIN (${waiting}) w ON w.code_tries < ? WHERE 1
       ON CONFLICT(day, address) DO UPDATE SET n = n + excluded.n`,
    )
    .bind(utcDay(nowMs), address, ...params);
}

export async function redeemCode(
  db: D1Database,
  email: string,
  code: string,
  nowMs: number,
  folding = NOTHING_TO_FOLD,
): Promise<Redeemed | null> {
  const [codeHash, address] = await Promise.all([hashToken(code), hashToken(email)]);
  const [, tried] = await db.batch<{ token_hash: string; opens: number }>([
    countGuess(db, address, nowMs, WAITING_CODE, [codeHash, email, nowMs, ACCOUNT_TTL.codeTries]),
    db
      .prepare(
        `UPDATE magic_links SET code_tries = code_tries + 1
          WHERE token_hash = (SELECT token_hash FROM (${WAITING_CODE})) AND code_tries < ?
          RETURNING token_hash, code_hash = ? AND ${CODES_LEFT} AS opens`,
      )
      .bind(email, nowMs, ACCOUNT_TTL.codeTries, codeHash, ...codesLeft(address, nowMs)),
  ]);
  const link = tried.results[0];
  return link?.opens ? spendLink(db, link.token_hash, nowMs, folding) : null;
}

export async function openSession(
  db: D1Database,
  userId: string,
  kind: 'web' | 'device',
  name: string | null,
  nowMs: number,
  client: Client = NO_CLIENT,
  newUser: D1PreparedStatement | null = null,
): Promise<string> {
  const token = newToken();
  const session = db
    .prepare(
      'INSERT INTO sessions (token_hash, user_id, kind, name, created, last_seen, expires, platform, client) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(
      await hashToken(token),
      userId,
      kind,
      name || null,
      nowMs,
      nowMs,
      kind === 'web' ? nowMs + ACCOUNT_TTL.webSessionMs : null,
      client.platform,
      client.client,
    );
  await db.batch(newUser ? [newUser, session] : [session]);
  return token;
}

export function platformFromAgent(ua: string | null): 'android' | 'mac' | null {
  if (!ua) return null;
  if (/Dalvik|Android/i.test(ua)) return 'android';
  if (/CFNetwork|Darwin/i.test(ua)) return 'mac';
  return null;
}

export const PLATFORMS = ['android', 'mac', 'ios'] as const;
export type Platform = (typeof PLATFORMS)[number];

export interface Client {
  platform: Platform | null;
  client: string | null;
}
const NO_CLIENT: Client = { platform: null, client: null };

export function clientFrom(req: Request): Client {
  const raw = req.headers.get('x-terminus-client')?.trim().toLowerCase() ?? '';
  const m = /^([a-z]+)(?:-([a-z]{1,12}))?\/([0-9a-z][0-9a-z.+-]{0,19})$/.exec(raw);
  const platform = m ? PLATFORMS.find((p) => p === m[1]) : undefined;
  if (m && platform) return { platform, client: raw };
  return { platform: platformFromAgent(req.headers.get('user-agent')), client: null };
}

export const KV_MIN_CLIENT = 'config:minClient';
export const KEYED = [
  '/api/next',
  '/api/trip',
  '/api/arrivals',
  '/api/buses',
  '/api/lines',
  '/api/line',
  '/api/campus',
  '/api/stops/pairs',
];
export const UPDATE_REQUIRED = { error: 'Update terminus to keep using it.', update: true } as const;

function versionParts(v: string): { core: number[]; pre: number[] | null } | null {
  const m = /^(\d+(?:\.\d+)*)(-[a-z]*\.?(\d+(?:\.\d+)*)?)?(?:\+.*)?$/.exec(v.trim().toLowerCase());
  if (!m) return null;
  const pre = m[2] ? (m[3] ?? '0').split('.').map(Number) : null;
  return { core: m[1].split('.').map(Number), pre };
}

export function versionBelow(version: string, min: string): boolean {
  const v = versionParts(version);
  const lo = versionParts(min);
  if (!v || !lo) return false;
  const core = compareNums(v.core, lo.core);
  if (core !== 0) return core < 0;
  if (v.pre && !lo.pre) return true;
  if (!v.pre || !lo.pre) return false;
  return compareNums(v.pre, lo.pre) < 0;
}

type Minimums = Record<string, string>;

const minimumsIn = (parsed: unknown): Minimums =>
  parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? Object.fromEntries(Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string'))
    : {};

const minClients = kvMemo(
  TTL.versionMemoMs,
  async (env: Env): Promise<Minimums> => {
    try {
      return minimumsIn(await env.KV.get(KV_MIN_CLIENT, { type: 'json', cacheTtl: TTL.minClientNearS }));
    } catch (err) {
      console.error(`ignoring ${KV_MIN_CLIENT}:`, err instanceof Error ? err.message : String(err));
      return {};
    }
  },
  TTL.minClientHeldMs,
);

async function minimums(env: Env, nowMs: number): Promise<Minimums> {
  const read = minClients.get(env, nowMs);
  const copy = minClients.holds(env, nowMs) ? undefined : copied(env, KV_MIN_CLIENT, nowMs, TTL.minClientCopyMs, minimumsIn);
  if (!copy) return read;
  outliveRequest(read);
  return copy;
}

const wantsCopies = (env: Env, req: Request, nowMs: number): boolean =>
  copiesOn(env) && !(holdsCalendar(env, nowMs) && (clientFrom(req).client === null || minClients.holds(env, nowMs)));

export async function clientOutdated(env: Env, req: Request, nowMs: number): Promise<boolean> {
  const { platform, client } = clientFrom(req);
  if (!platform || !client) return false;
  const min = (await minimums(env, nowMs))[platform];
  return min !== undefined && versionBelow(client.slice(client.indexOf('/') + 1), min);
}

export async function createAnonymous(db: D1Database, name: string, client: Client, nowMs: number): Promise<string> {
  const { id, insert } = newAnonymousUser(db, 'app', nowMs);
  return openSession(db, id, 'device', name, nowMs, client, insert);
}

export async function createAnonymousWeb(db: D1Database, nowMs: number): Promise<{ token: string; userId: string }> {
  const { id, insert } = newAnonymousUser(db, 'web', nowMs);
  return { token: await openSession(db, id, 'web', null, nowMs, NO_CLIENT, insert), userId: id };
}

function newAnonymousUser(db: D1Database, via: 'app' | 'web', nowMs: number): { id: string; insert: D1PreparedStatement } {
  const id = crypto.randomUUID();
  const insert = db.prepare('INSERT INTO users (id, email, created, last_seen, via) VALUES (?, NULL, ?, ?, ?)').bind(id, nowMs, nowMs, via);
  return { id, insert };
}

export function tokenFrom(req: Request): string | null {
  const auth = req.headers.get('authorization');
  if (auth?.startsWith('Bearer ')) return auth.slice(7).trim() || null;
  return cookieToken(req);
}

const cookieToken = (req: Request): string | null => onlyCookie(req.headers.get('cookie'), SESSION_COOKIE);

export const signsInByCookie = (req: Request): boolean => !req.headers.get('authorization')?.startsWith('Bearer ') && hasSessionCookie(req);

export function hasSessionCookie(req: Request): boolean {
  return cookieToken(req) !== null;
}

function withoutCopies<T>(err: unknown, lookUp: () => Promise<T>): Promise<T> {
  const reason = err instanceof Error ? err.message : String(err);
  if (!reason.includes('kv_copies')) throw err;
  console.error('kv_copies not read:', reason);
  return lookUp();
}

export async function authenticate(
  db: D1Database,
  req: Request,
  nowMs: number,
  ctx?: ExecutionContext,
  { withProfile = false, dayOf = null, copiesFor }: { withProfile?: boolean; dayOf?: string | null; copiesFor?: Env } = {},
): Promise<SessionInfo | null> {
  const token = tokenFrom(req);
  if (!token) return null;
  const hash = await hashToken(token);
  const copiesEnv = copiesFor && wantsCopies(copiesFor, req, nowMs) ? copiesFor : null;
  const lookUp = (columns: string) =>
    db
      .prepare(
        `SELECT s.kind, s.created, s.last_seen, s.expires, s.client, u.id, u.email, s.paired${withProfile ? ', p.json AS profile, p.updated' : ''}${dayOf ? ', t.day' : ''}${columns}
         FROM sessions s JOIN users u ON u.id = s.user_id
         ${withProfile ? 'LEFT JOIN profiles p ON p.user_id = u.id' : ''}
         ${dayOf ? 'LEFT JOIN trip_days t ON t.user_id = u.id AND t.date = ?' : ''}
        WHERE s.token_hash = ?`,
      )
      .bind(...(dayOf ? [dayOf] : []), hash)
      .first<{
        kind: 'web' | 'device';
        created: number;
        last_seen: number;
        expires: number | null;
        client: string | null;
        id: string;
        email: string | null;
        paired: number;
        profile?: string | null;
        updated?: number | null;
        day?: string | null;
        copies?: string;
      }>();
  const row = await (copiesEnv ? lookUp(`, ${COPIES_COLUMN}`).catch((err) => withoutCopies(err, () => lookUp(''))) : lookUp(''));
  if (!row) return null;
  if (copiesEnv) carryCopies(copiesEnv, row.copies);
  if (row.expires !== null && row.expires < nowMs) return null;
  if (row.kind === 'web' && row.email !== null && nowMs - row.created > ACCOUNT_TTL.webSessionMaxMs) return null;
  if (row.kind === 'device' && nowMs - row.last_seen > DEVICE_IDLE_MS) return null;

  const client = row.kind === 'device' ? clientFrom(req) : NO_CLIENT;
  if (nowMs - row.last_seen > ACCOUNT_TTL.touchMs || (client.client !== null && client.client !== row.client)) {
    const touchBoth = () =>
      db.batch([
        db
          .prepare(
            'UPDATE sessions SET last_seen = ?, platform = CASE WHEN ? IS NOT NULL THEN ? ELSE COALESCE(platform, ?) END, client = COALESCE(?, client) WHERE token_hash = ?',
          )
          .bind(nowMs, client.client, client.platform, client.platform, client.client, hash),
        db.prepare('UPDATE users SET last_seen = ? WHERE id = ?').bind(nowMs, row.id),
      ]);
    const touch = ctx ? inBackground(touchBoth) : touchBoth();
    if (ctx) ctx.waitUntil(touch.catch((err) => console.error('last_seen not updated:', err instanceof Error ? err.message : String(err))));
    else await touch;
  }
  const paired = row.email === null && row.paired === 1;
  const session: SessionInfo = { user: { id: row.id, email: row.email }, kind: row.kind, tokenHash: hash, paired, expires: row.expires };
  if (dayOf) session.day = dayFromRow(row.day);
  if (withProfile) session.profile = row.profile ? { json: fromStored(row.profile), updated: row.updated! } : null;
  return session;
}

export async function renewWebSession(db: D1Database, session: SessionInfo, nowMs: number): Promise<boolean> {
  if (session.kind !== 'web' || session.expires === null || session.expires >= nowMs + ACCOUNT_TTL.webRenewBelowMs) return false;
  const r = await db
    .prepare("UPDATE sessions SET expires = ? WHERE token_hash = ? AND kind = 'web' AND expires IS NOT NULL AND expires < ?")
    .bind(nowMs + ACCOUNT_TTL.webSessionMs, session.tokenHash, nowMs + ACCOUNT_TTL.webRenewBelowMs)
    .run();
  return (r.meta.changes ?? 0) > 0;
}

export async function endSession(db: D1Database, tokenHash: string): Promise<void> {
  await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
}

export function sessionCookie(token: string, maxAgeS: number): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeS}`;
}

export const SIGNED_IN = 'EXISTS (SELECT 1 FROM sessions WHERE token_hash = ? AND user_id = ?)';

export async function createPairCode(
  db: D1Database,
  { user, tokenHash }: SessionInfo,
  nowMs: number,
): Promise<{ code: string; expires: number } | null> {
  const code = newPairCode();
  const expires = nowMs + ACCOUNT_TTL.pairCodeMs;
  const [, made] = await db.batch([
    db.prepare('DELETE FROM pair_codes WHERE user_id = ? OR (code = ? AND expires < ?)').bind(user.id, code, nowMs),
    db
      .prepare(`INSERT INTO pair_codes (code, user_id, expires) SELECT ?, ?, ? WHERE ${SIGNED_IN} RETURNING code`)
      .bind(code, user.id, expires, tokenHash, user.id),
  ]);
  return made.results.length ? { code, expires } : null;
}

export function isWatch(client: Pick<Client, 'client'>): boolean {
  return client.client?.startsWith('ios-watch/') ?? false;
}

export async function pairCodeOwner(db: D1Database, code: string, nowMs: number, client: Client): Promise<{ email: string | null } | null> {
  const row = await db
    .prepare(
      'SELECT u.email FROM pair_codes p JOIN users u ON u.id = p.user_id WHERE p.code = ? AND p.expires >= ? AND (u.email IS NOT NULL OR ?)',
    )
    .bind(code, nowMs, isWatch(client) ? 1 : 0)
    .first<{ email: string | null }>();
  return row ? { email: row.email } : null;
}

export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  return `${local.slice(0, 1)}•••@${domain}`;
}

export const MAX_WATCHES = 5;

async function watchesFull(db: D1Database, code: string, nowMs: number): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 FROM pair_codes p JOIN users u ON u.id = p.user_id WHERE p.code = ? AND p.expires >= ? AND u.email IS NULL
        AND (SELECT COUNT(*) FROM sessions s WHERE s.user_id = p.user_id AND s.paired = 1) >= ?`,
    )
    .bind(code, nowMs, MAX_WATCHES)
    .first();
  return row !== null;
}

export async function redeemPairCode(
  db: D1Database,
  code: string,
  name: string,
  nowMs: number,
  client: Client = NO_CLIENT,
): Promise<{ token: string; email: string | null } | 'full' | null> {
  const token = newToken();
  const tokenHash = await hashToken(token);
  const [made] = await db.batch([
    db
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, kind, name, created, last_seen, expires, platform, client, paired)
         SELECT ?, p.user_id, 'device', ?, ?, ?, NULL, ?, ?, 1 FROM pair_codes p JOIN users u ON u.id = p.user_id
          WHERE p.code = ? AND p.expires >= ? AND (u.email IS NOT NULL OR ?)
            AND (u.email IS NOT NULL OR (SELECT COUNT(*) FROM sessions s WHERE s.user_id = p.user_id AND s.paired = 1) < ?) RETURNING user_id`,
      )
      .bind(tokenHash, name, nowMs, nowMs, client.platform, client.client, code, nowMs, isWatch(client) ? 1 : 0, MAX_WATCHES),
    db.prepare('DELETE FROM pair_codes WHERE code = ? AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?)').bind(code, tokenHash),
  ]);
  const userId = (made?.results?.[0] as { user_id: string } | undefined)?.user_id;
  if (!userId) return isWatch(client) && (await watchesFull(db, code, nowMs)) ? 'full' : null;
  const user = await db.prepare('SELECT email FROM users WHERE id = ?').bind(userId).first<{ email: string | null }>();
  return { token, email: user?.email ?? null };
}

export interface DeviceRow {
  id: string;
  name: string | null;
  platform: string | null;
  watch: boolean;
  created: number;
  lastSeen: number;
  current: boolean;
}

export async function listDevices(db: D1Database, userId: string, currentHash: string | null = null): Promise<DeviceRow[]> {
  const { results } = await db
    .prepare(
      "SELECT substr(token_hash, 1, 16) AS id, name, platform, client, created, last_seen AS lastSeen FROM sessions WHERE user_id = ? AND kind = 'device' ORDER BY created",
    )
    .bind(userId)
    .all<Omit<DeviceRow, 'current' | 'watch'> & { client: string | null }>();
  return results.map((d) => ({
    id: d.id,
    name: d.name,
    platform: d.platform,
    watch: isWatch(d),
    created: d.created,
    lastSeen: d.lastSeen,
    current: currentHash !== null && currentHash.startsWith(d.id),
  }));
}

export async function revokeDevice(db: D1Database, userId: string, id: string): Promise<string | null> {
  if (!/^[0-9a-f]{16}$/.test(id)) return null;
  const row = await db
    .prepare("DELETE FROM sessions WHERE user_id = ? AND kind = 'device' AND substr(token_hash, 1, 16) = ? RETURNING name")
    .bind(userId, id)
    .first<{ name: string | null }>();
  return row ? (row.name ?? '') : null;
}

export async function mailDeviceAdded(env: Env, email: string | null, name: string, nowMs: number): Promise<void> {
  if (!email || !env.EMAIL || !env.EMAIL_FROM) return;
  const t = m();
  const device = name.trim() || t.aDevice;
  const when = t.singaporeTime(new Date(nowMs + 8 * 3_600_000).toISOString().replace('T', ' ').slice(0, 16));
  const site = linkOrigin(env);
  await sendMail(env, {
    from: { email: env.EMAIL_FROM, name: mailName(env) },
    to: email,
    subject: t.deviceAddedSubject(device),
    text: t.deviceAddedText(device, when, site),
    html: await (await mail()).deviceAddedHtml({ origin: site, beta: isBeta(env), device, when, site }),
  });
}

export interface ProfileRow {
  json: string;
}

export const profileQuery = (db: D1Database, userId: string) => db.prepare('SELECT json FROM profiles WHERE user_id = ?').bind(userId);

export async function loadProfileJson(db: D1Database, userId: string): Promise<unknown | null> {
  const row = await profileQuery(db, userId).first<ProfileRow>();
  return row ? fromStored(row.json) : null;
}

export async function loadProfileRow(db: D1Database, userId: string): Promise<SavedProfile | null> {
  const row = await db
    .prepare('SELECT json, updated FROM profiles WHERE user_id = ?')
    .bind(userId)
    .first<{ json: string; updated: number }>();
  return row ? { json: fromStored(row.json), updated: row.updated } : null;
}

export async function saveProfileJson(db: D1Database, userId: string, profile: unknown, nowMs: number): Promise<number> {
  const row = await db
    .prepare(
      'INSERT INTO profiles (user_id, json, updated) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET json = excluded.json, updated = MAX(excluded.updated, profiles.updated + 1) RETURNING updated',
    )
    .bind(userId, profileText(profile), nowMs)
    .first<{ updated: number }>();
  return row?.updated ?? nowMs;
}

export async function saveProfileIf(
  db: D1Database,
  userId: string,
  profile: unknown,
  nowMs: number,
  from: number | null,
): Promise<number | null> {
  const json = profileText(profile);
  const row =
    from === null
      ? await db
          .prepare('INSERT INTO profiles (user_id, json, updated) VALUES (?, ?, ?) ON CONFLICT(user_id) DO NOTHING RETURNING updated')
          .bind(userId, json, nowMs)
          .first<{ updated: number }>()
      : await db
          .prepare('UPDATE profiles SET json = ?, updated = ? WHERE user_id = ? AND updated = ? RETURNING updated')
          .bind(json, Math.max(nowMs, from + 1), userId, from)
          .first<{ updated: number }>();
  return row?.updated ?? null;
}

export async function endAllSessions(db: D1Database, user: User): Promise<number> {
  const [r] = await db.batch([
    db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
    db.prepare('DELETE FROM pair_codes WHERE user_id = ?').bind(user.id),
    db.prepare('DELETE FROM magic_links WHERE email = ?').bind(user.email),
    db.prepare("DELETE FROM login_requests WHERE email = ? AND status IN ('pending', 'approved')").bind(user.email),
  ]);
  return r.meta?.changes ?? 0;
}

const forgetHashes = (db: D1Database, { address, inbox }: Hashes, nowMs: number): D1PreparedStatement[] => [
  db.prepare('DELETE FROM inbox_mail WHERE inbox = ?').bind(inbox),
  db.prepare('DELETE FROM wrong_codes WHERE day IN (?, ?) AND address = ?').bind(utcDay(nowMs), utcDay(nowMs - 86_400_000), address),
];

export async function deleteAccount(db: D1Database, user: User, nowMs: number): Promise<void> {
  const hashes = user.email === null ? null : await mailHashes(user.email);
  await db.batch([
    ...(hashes ? forgetHashes(db, hashes, nowMs) : []),
    db.prepare('DELETE FROM magic_links WHERE email = ?').bind(user.email),
    db.prepare('DELETE FROM login_requests WHERE email = ? OR anon_user_id = ?').bind(user.email, user.id),
    db.prepare('DELETE FROM users WHERE id = ?').bind(user.id),
  ]);
}

function pushOf(token: string | null): { service: 'firebase' | 'web' | 'apple'; address: unknown } | null {
  if (!token) return null;
  if (/^apns(la|start)?:/.test(token)) return { service: 'apple', address: token };
  if (!token.startsWith('web:')) return { service: 'firebase', address: token };
  try {
    return { service: 'web', address: JSON.parse(token.slice(4)) };
  } catch {
    return { service: 'web', address: token.slice(4) };
  }
}

const iso = (ms: number | null | undefined) => (ms ? new Date(ms).toISOString() : null);

export async function exportAccount(db: D1Database, user: User, today: unknown = null): Promise<Record<string, unknown>> {
  const row = await db
    .prepare('SELECT created, last_seen AS lastSeen, via, email_added AS emailAdded, ask_from AS askFrom FROM users WHERE id = ?')
    .bind(user.id)
    .first<{ created: number; lastSeen: number; via: string; emailAdded: number | null; askFrom: number | null }>();
  const profile = await loadProfileJson(db, user.id);
  const { results: sessions } = await db
    .prepare(
      'SELECT kind, name, platform, client, push_token AS push, live_token AS live, start_token AS liveStart, push_lang AS pushLang, push_alerts AS pushAlerts, push_h12 AS pushH12, created, last_seen AS lastSeen, expires FROM sessions WHERE user_id = ? ORDER BY created',
    )
    .bind(user.id)
    .all<{
      kind: string;
      name: string | null;
      platform: string | null;
      client: string | null;
      push: string | null;
      live: string | null;
      liveStart: string | null;
      pushLang: string | null;
      pushAlerts: number | null;
      pushH12: number | null;
      created: number;
      lastSeen: number;
      expires: number | null;
    }>();
  const { results: requests } = await db
    .prepare(
      'SELECT device_name AS device, platform, status, created, expires FROM login_requests WHERE email = ? OR anon_user_id = ? ORDER BY created',
    )
    .bind(user.email, user.id)
    .all<{ device: string; platform: string | null; status: string; created: number; expires: number }>();
  const { results: apiKeys } = await db
    .prepare('SELECT name, hint, created, last_used AS lastUsed FROM api_keys WHERE user_id = ? ORDER BY created')
    .bind(user.id)
    .all<{ name: string; hint: string; created: number; lastUsed: number | null }>();
  const { results: feedback } = await db
    .prepare(
      'SELECT created, kind, reason, note, platform, app_version AS appVersion, context, reply_to AS replyTo FROM feedback WHERE user_id = ? ORDER BY created',
    )
    .bind(user.id)
    .all<{
      created: number;
      kind: string;
      reason: string | null;
      note: string;
      platform: string;
      appVersion: string | null;
      context: string | null;
      replyTo: string | null;
    }>();
  const trips = await exportOutcomes(db, user.id);
  return {
    email: user.email,
    created: iso(row?.created),
    lastSeen: iso(row?.lastSeen),
    startedIn: row?.via ?? null,
    emailAdded: iso(row?.emailAdded),
    askFrom: iso(row?.askFrom),
    profile,
    ...trips,
    today: wellFormed(today),
    sessions: sessions.map((r) => ({
      kind: r.kind,
      name: r.name,
      platform: r.platform,
      app: r.client,
      push: pushOf(r.push),
      liveActivityPush: pushOf(r.live),
      liveActivityStartPush: pushOf(r.liveStart),
      pushLanguage: r.pushLang,
      pushAlerts: r.pushAlerts === null ? null : r.pushAlerts !== 0,
      pushClock: r.pushH12 === null ? null : r.pushH12 !== 0 ? '12' : '24',
      created: new Date(r.created).toISOString(),
      lastSeen: new Date(r.lastSeen).toISOString(),
      expires: iso(r.expires),
    })),
    signInRequests: requests.map((r) => ({
      device: r.device,
      platform: r.platform,
      status: r.status,
      created: iso(r.created),
      expires: iso(r.expires),
    })),
    apiKeys: apiKeys.map((k) => ({
      name: k.name,
      endsWith: k.hint,
      created: new Date(k.created).toISOString(),
      lastUsed: k.lastUsed ? new Date(k.lastUsed).toISOString() : null,
    })),
    feedback: feedback.map((f) => ({
      created: new Date(f.created).toISOString(),
      kind: f.kind,
      reason: f.reason,
      note: f.note,
      platform: f.platform,
      appVersion: f.appVersion,
      replyTo: f.replyTo,
      answer: f.context ? fromStored(f.context) : null,
    })),
  };
}
