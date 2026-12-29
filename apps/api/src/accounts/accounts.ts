import type { DayRecord } from '../answer/trip.ts';
import { dayFromRow } from '../answer/triprow.ts';
import type { Env } from '../types.ts';
import { DEVICE_IDLE_MS } from '../ops/sweeps.ts';
import { TTL } from '../config.ts';
import { shortDigest } from '../http.ts';
import { onlyCookie } from '../cookies.ts';
import { kvMemo } from '../memo.ts';
import { inBackground } from '../timing.ts';
import { outliveRequest } from '../afterwards.ts';
import { COPIES_COLUMN, carryCopies, copied, copiesOn } from '../kvcopies.ts';
import { holdsCalendar } from '../timetable/calendarsync.ts';
import { PROFILE_LIMITS } from '../timetable/profile.ts';
import { fromStored, wellFormed } from '../text.ts';
import { compareNums } from '../feeds/appversion.ts';
import { b64url } from '../push/webpush.ts';

export const ACCOUNT_TTL = {
  webSessionMs: 30 * 86_400_000,
  webRenewBelowMs: 23 * 86_400_000,
  pairCodeMs: 10 * 60_000,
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

export function newPairCode(): string {
  const under = 256 - (256 % PAIR_ALPHABET.length);
  const out: string[] = [];
  while (out.length < 6) {
    for (const b of crypto.getRandomValues(new Uint8Array(12))) {
      if (b < under && out.length < 6) out.push(PAIR_ALPHABET[b % PAIR_ALPHABET.length]);
    }
  }
  return out.join('');
}

export function normalizePairCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const c = raw.replace(/[\s-]/g, '').toUpperCase();
  return c.length === 6 && [...c].every((ch) => PAIR_ALPHABET.includes(ch)) ? c : null;
}

export class ProfileTooBig extends Error {}

function profileText(profile: unknown): string {
  const json = JSON.stringify(profile);
  if (new TextEncoder().encode(json).length > PROFILE_LIMITS.bytes)
    throw new ProfileTooBig(`a profile is over ${PROFILE_LIMITS.bytes} bytes`);
  return json;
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
  return NO_CLIENT;
}

export const KV_MIN_CLIENT = 'config:minClient';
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
  const insert = db.prepare('INSERT INTO users (id, created, last_seen, via) VALUES (?, ?, ?, ?)').bind(id, nowMs, nowMs, via);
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
        `SELECT s.kind, s.last_seen, s.expires, s.client, u.id, u.email, s.paired${withProfile ? ', p.json AS profile, p.updated' : ''}${dayOf ? ', t.day' : ''}${columns}
         FROM sessions s JOIN users u ON u.id = s.user_id
         ${withProfile ? 'LEFT JOIN profiles p ON p.user_id = u.id' : ''}
         ${dayOf ? 'LEFT JOIN trip_days t ON t.user_id = u.id AND t.date = ?' : ''}
        WHERE s.token_hash = ?`,
      )
      .bind(...(dayOf ? [dayOf] : []), hash)
      .first<{
        kind: 'web' | 'device';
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
  if (row.kind === 'device' && nowMs - row.last_seen > DEVICE_IDLE_MS) return null;

  const client = row.kind === 'device' ? clientFrom(req) : NO_CLIENT;
  if (nowMs - row.last_seen > ACCOUNT_TTL.touchMs || (client.client !== null && client.client !== row.client)) {
    const touchBoth = () =>
      db.batch([
        db
          .prepare(
            'UPDATE sessions SET last_seen = ?, platform = CASE WHEN ? IS NOT NULL THEN ? ELSE platform END, client = COALESCE(?, client) WHERE token_hash = ?',
          )
          .bind(nowMs, client.client, client.platform, client.client, hash),
        db.prepare('UPDATE users SET last_seen = ? WHERE id = ?').bind(nowMs, row.id),
      ]);
    const touch = ctx ? inBackground(touchBoth) : touchBoth();
    if (ctx) ctx.waitUntil(touch.catch((err) => console.error('last_seen not updated:', err instanceof Error ? err.message : String(err))));
    else await touch;
  }
  const session: SessionInfo = {
    user: { id: row.id, email: row.email },
    kind: row.kind,
    tokenHash: hash,
    paired: row.paired === 1,
    expires: row.expires,
  };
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

export async function watchCodeLive(db: D1Database, code: string, nowMs: number, client: Client): Promise<boolean> {
  if (!isWatch(client)) return false;
  return (await db.prepare('SELECT 1 FROM pair_codes WHERE code = ? AND expires >= ?').bind(code, nowMs).first()) !== null;
}

export const MAX_WATCHES = 5;

async function watchesFull(db: D1Database, code: string, nowMs: number): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 FROM pair_codes p WHERE p.code = ? AND p.expires >= ?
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
): Promise<{ token: string } | 'full' | null> {
  if (!isWatch(client)) return null;
  const token = newToken();
  const tokenHash = await hashToken(token);
  const [made] = await db.batch([
    db
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, kind, name, created, last_seen, expires, platform, client, paired)
         SELECT ?, p.user_id, 'device', ?, ?, ?, NULL, ?, ?, 1 FROM pair_codes p
          WHERE p.code = ? AND p.expires >= ?
            AND (SELECT COUNT(*) FROM sessions s WHERE s.user_id = p.user_id AND s.paired = 1) < ? RETURNING user_id`,
      )
      .bind(tokenHash, name, nowMs, nowMs, client.platform, client.client, code, nowMs, MAX_WATCHES),
    db.prepare('DELETE FROM pair_codes WHERE code = ? AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?)').bind(code, tokenHash),
  ]);
  if (made.results.length) return { token };
  return (await watchesFull(db, code, nowMs)) ? 'full' : null;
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

export async function endAllSessions(db: D1Database, userId: string): Promise<number> {
  const [r] = await db.batch([
    db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM pair_codes WHERE user_id = ?').bind(userId),
  ]);
  return r.meta?.changes ?? 0;
}

export async function deleteAccount(db: D1Database, userId: string): Promise<void> {
  await db.prepare('DELETE FROM users WHERE id = ?').bind(userId).run();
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

export async function exportAccount(db: D1Database, userId: string, today: unknown = null): Promise<Record<string, unknown>> {
  const row = await db
    .prepare('SELECT created, last_seen AS lastSeen, via FROM users WHERE id = ?')
    .bind(userId)
    .first<{ created: number; lastSeen: number; via: string }>();
  const profile = await loadProfileJson(db, userId);
  const { results: sessions } = await db
    .prepare(
      'SELECT kind, name, platform, client, push_token AS push, live_token AS live, start_token AS liveStart, push_lang AS pushLang, push_alerts AS pushAlerts, push_h12 AS pushH12, created, last_seen AS lastSeen, expires FROM sessions WHERE user_id = ? ORDER BY created',
    )
    .bind(userId)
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
  const { results: apiKeys } = await db
    .prepare('SELECT name, hint, created, last_used AS lastUsed FROM api_keys WHERE user_id = ? ORDER BY created')
    .bind(userId)
    .all<{ name: string; hint: string; created: number; lastUsed: number | null }>();
  const { results: feedback } = await db
    .prepare(
      'SELECT created, kind, reason, note, platform, app_version AS appVersion, context FROM feedback WHERE user_id = ? ORDER BY created',
    )
    .bind(userId)
    .all<{
      created: number;
      kind: string;
      reason: string | null;
      note: string;
      platform: string;
      appVersion: string | null;
      context: string | null;
    }>();
  return {
    created: iso(row?.created),
    lastSeen: iso(row?.lastSeen),
    startedIn: row?.via ?? null,
    profile,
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
      answer: f.context ? fromStored(f.context) : null,
    })),
  };
}
