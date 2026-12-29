import { m } from '../i18n.ts';
import { ACCOUNT_TTL, type Client, type SessionInfo, devicesOf, hashToken, live, liveAt, newToken } from './accounts.ts';
import { ANY_BROWSER } from './browser.ts';

export const MAX_DEVICES = 5;
export const MAX_WATCHES = 5;

const PAIR_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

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

const watchesOf = (user: string) => `(SELECT COUNT(*) FROM sessions w WHERE w.user_id = ${user} AND w.phone IS NOT NULL AND ${live('w')})`;
const MANAGES = 'EXISTS (SELECT 1 FROM sessions WHERE token_hash = ? AND user_id = ? AND phone IS NULL)';

const leaving = (db: D1Database, tokenHash: string, nowMs: number): D1PreparedStatement[] => [
  db
    .prepare(
      `DELETE FROM users WHERE id = (SELECT user_id FROM sessions WHERE token_hash = ? AND phone IS NULL)
          AND NOT EXISTS (SELECT 1 FROM sessions d WHERE d.user_id = users.id AND d.token_hash != ? AND d.phone IS NULL AND ${live('d')})
        RETURNING id`,
    )
    .bind(tokenHash, tokenHash, ...liveAt(nowMs)),
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash),
];

const deletedUsers = (...r: D1Result[]): string[] => r.flatMap(({ results }) => (results as { id: string }[]).map(({ id }) => id));

export async function leave(db: D1Database, tokenHash: string, nowMs: number): Promise<string[]> {
  const [gone] = await db.batch(leaving(db, tokenHash, nowMs));
  return deletedUsers(gone);
}

export async function endReplaced(db: D1Database, { tokenHash, replaces }: SessionInfo, nowMs: number): Promise<string[]> {
  if (replaces === null) return [];
  const [left, , unclaimed] = await db.batch([
    ...leaving(db, replaces, nowMs),
    db
      .prepare(
        `DELETE FROM users WHERE id IN (SELECT user_id FROM sessions WHERE replaces = ? AND token_hash != ?)
            AND NOT EXISTS (SELECT 1 FROM sessions d WHERE d.user_id = users.id AND (d.replaces IS NOT ? OR d.token_hash = ?)
              AND d.phone IS NULL AND ${live('d')})
          RETURNING id`,
      )
      .bind(replaces, tokenHash, replaces, tokenHash, ...liveAt(nowMs)),
    db.prepare('DELETE FROM sessions WHERE replaces = ? AND token_hash != ?').bind(replaces, tokenHash),
    db.prepare('UPDATE sessions SET replaces = NULL WHERE token_hash = ?').bind(tokenHash),
  ]);
  return deletedUsers(left, unclaimed);
}

export async function deleteAccount(db: D1Database, { user, tokenHash }: SessionInfo): Promise<string[]> {
  const [gone] = await db.batch([
    db.prepare(`DELETE FROM users WHERE id = ? AND ${MANAGES} RETURNING id`).bind(user.id, tokenHash, user.id),
  ]);
  return deletedUsers(gone);
}

export async function createPairCode(
  db: D1Database,
  { user, tokenHash }: SessionInfo,
  nowMs: number,
): Promise<{ code: string; expires: number } | null> {
  const code = newPairCode();
  const expires = nowMs + ACCOUNT_TTL.pairCodeMs;
  const [, made] = await db.batch([
    db
      .prepare(`DELETE FROM pair_codes WHERE (user_id = ? OR (code = ? AND expires < ?)) AND ${MANAGES}`)
      .bind(user.id, code, nowMs, tokenHash, user.id),
    db
      .prepare(`INSERT INTO pair_codes (code, user_id, expires, maker) SELECT ?, ?, ?, ? WHERE ${MANAGES} RETURNING code`)
      .bind(code, user.id, expires, tokenHash, tokenHash, user.id),
  ]);
  return made.results.length ? { code, expires } : null;
}

export function isWatch(client: Pick<Client, 'client'>): boolean {
  return client.client?.startsWith('ios-watch/') ?? false;
}

const A_LIVE_CODE = `pair_codes p JOIN sessions k ON k.token_hash = p.maker WHERE p.code = ? AND p.expires >= ? AND ${live('k')}`;
const FROM_AN_IPHONE = "k.kind = 'device' AND k.platform = 'ios' AND k.phone IS NULL";
const codeFor = (watch: boolean) => (watch ? `${A_LIVE_CODE} AND ${FROM_AN_IPHONE}` : A_LIVE_CODE);

export interface CodeMaker {
  userId: string;
  name: string;
  platform: string | null;
}

export async function codeMaker(db: D1Database, code: string, client: Client, nowMs: number): Promise<CodeMaker | null> {
  const row = await db
    .prepare(`SELECT k.user_id AS userId, k.kind, k.name, k.platform FROM ${codeFor(isWatch(client))}`)
    .bind(code, nowMs, ...liveAt(nowMs))
    .first<Named & { userId: string }>();
  return row && { userId: row.userId, name: deviceLabel(row), platform: platformOf(row) };
}

const UNCLAIMED = `(SELECT COUNT(*) FROM sessions u WHERE u.user_id = p.user_id AND u.replaces = ? AND ${live('u')})`;

export interface Joining {
  kind: 'web' | 'device';
  name: string;
  client: Client;
  replaces?: string | null;
}

export async function redeemPairCode(
  db: D1Database,
  code: string,
  { kind, name, client, replaces = null }: Joining,
  nowMs: number,
): Promise<{ token: string } | 'full' | null> {
  const watch = kind === 'device' && isWatch(client);
  const token = newToken();
  const tokenHash = await hashToken(token);
  const [room, most] = watch
    ? [`${watchesOf('p.user_id')} < ?`, [...liveAt(nowMs), MAX_WATCHES]]
    : [`${devicesOf('p.user_id')} - ${UNCLAIMED} < ?`, [...liveAt(nowMs), replaces, ...liveAt(nowMs), MAX_DEVICES]];
  const usable = [code, nowMs, ...liveAt(nowMs)];
  const [made] = await db.batch([
    db
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, kind, name, created, last_seen, expires, platform, client, phone, replaces)
         SELECT ?, p.user_id, ?, ?, ?, ?, ?, ?, ?, ${watch ? 'p.maker' : 'NULL'}, ? FROM ${codeFor(watch)} AND ${room} RETURNING user_id`,
      )
      .bind(
        tokenHash,
        kind,
        name || null,
        nowMs,
        nowMs,
        kind === 'web' ? nowMs + ACCOUNT_TTL.webSessionMs : null,
        client.platform,
        client.client,
        replaces,
        ...usable,
        ...most,
      ),
    db.prepare('DELETE FROM pair_codes WHERE code = ? AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?)').bind(code, tokenHash),
    db
      .prepare(
        `DELETE FROM sessions WHERE replaces = ? AND token_hash != ? AND user_id = (SELECT user_id FROM sessions WHERE token_hash = ?)`,
      )
      .bind(replaces, tokenHash, tokenHash),
  ]);
  if (made.results.length) return { token };
  const unspent = await db
    .prepare(`SELECT 1 FROM ${codeFor(watch)}`)
    .bind(...usable)
    .first();
  return unspent ? 'full' : null;
}

export async function giveRestoreTicket(db: D1Database, tokenHash: string): Promise<string | null> {
  const ticket = newToken();
  const kept = await db
    .prepare(
      `UPDATE sessions SET restore_hash = ?
        WHERE token_hash = ? AND kind = 'device' AND platform IN ('ios', 'android') AND phone IS NULL RETURNING user_id`,
    )
    .bind(await hashToken(ticket), tokenHash)
    .first();
  return kept ? ticket : null;
}

export async function redeemRestoreTicket(
  db: D1Database,
  ticket: string,
  { name, client }: Pick<Joining, 'name' | 'client'>,
  nowMs: number,
): Promise<{ token: string; ticket: string } | 'full' | null> {
  const made = { token: newToken(), ticket: newToken() };
  const given = await hashToken(ticket);
  const issuer = `sessions t WHERE t.restore_hash = ? AND ${live('t')}`;
  const usable = [given, ...liveAt(nowMs)];
  const [, joined] = await db.batch([
    db.prepare(`DELETE FROM sessions WHERE user_id = (SELECT t.user_id FROM ${issuer}) AND restored_with = ?`).bind(...usable, given),
    db
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, kind, name, created, last_seen, platform, client, restore_hash, restored_with)
         SELECT ?, t.user_id, 'device', ?, ?, ?, ?, ?, ?, ? FROM ${issuer} AND ${devicesOf('t.user_id')} < ? RETURNING user_id`,
      )
      .bind(
        await hashToken(made.token),
        name || null,
        nowMs,
        nowMs,
        client.platform,
        client.client,
        await hashToken(made.ticket),
        given,
        ...usable,
        ...liveAt(nowMs),
        MAX_DEVICES,
      ),
  ]);
  if (joined.results.length) return made;
  const usableStill = await db
    .prepare(`SELECT 1 FROM ${issuer}`)
    .bind(...usable)
    .first();
  return usableStill ? 'full' : null;
}

interface Named {
  kind: 'web' | 'device';
  name: string | null;
  platform: string | null;
}

const platformOf = ({ kind, platform }: Named): string | null => (kind === 'web' ? 'web' : platform);

function deviceLabel({ kind, name, platform }: Named, watch = false): string {
  if (kind === 'web') {
    const [browser, system] = (name ?? ANY_BROWSER).split(' on ');
    const said = browser === ANY_BROWSER ? m().aBrowser : browser;
    return system ? m().browserOn(said, system) : said;
  }
  if (name) return name;
  if (watch) return 'Apple Watch';
  return { ios: 'iPhone', android: m().anAndroidPhone, mac: 'Mac' }[platform ?? ''] ?? m().aDevice;
}

export interface DeviceRow {
  id: string;
  name: string;
  platform: string | null;
  watch: boolean;
  phone: string | null;
  created: number;
  lastSeen: number;
  current: boolean;
}

export async function listDevices(db: D1Database, userId: string, currentHash: string, nowMs: number): Promise<DeviceRow[]> {
  const { results } = await db
    .prepare(
      `SELECT substr(s.token_hash, 1, 16) AS id, substr(s.phone, 1, 16) AS phone, s.kind, s.name, s.platform, s.created,
              s.last_seen AS lastSeen
         FROM sessions s LEFT JOIN sessions k ON k.token_hash = s.phone
        WHERE s.user_id = ? AND ${live('s')} AND (s.phone IS NULL OR ${live('k')}) ORDER BY s.created, s.rowid`,
    )
    .bind(userId, ...liveAt(nowMs), ...liveAt(nowMs))
    .all<Named & { id: string; phone: string | null; created: number; lastSeen: number }>();
  return results.map((d) => ({
    id: d.id,
    name: deviceLabel(d, d.phone !== null),
    platform: platformOf(d),
    watch: d.phone !== null,
    phone: d.phone,
    created: d.created,
    lastSeen: d.lastSeen,
    current: currentHash.startsWith(d.id),
  }));
}

const DEVICE_ID = /^[0-9a-f]{16}$/;

export async function removeDevice(
  db: D1Database,
  { user, tokenHash }: SessionInfo,
  id: string,
): Promise<'removed' | 'itself' | 'unknown' | 'signedOut'> {
  if (!DEVICE_ID.test(id)) return 'unknown';
  if (tokenHash.startsWith(id)) return 'itself';
  const [removed, still] = await db.batch([
    db
      .prepare(`DELETE FROM sessions WHERE user_id = ? AND substr(token_hash, 1, 16) = ? AND ${MANAGES} RETURNING user_id`)
      .bind(user.id, id, tokenHash, user.id),
    db.prepare(`SELECT ${MANAGES} AS manages`).bind(tokenHash, user.id),
  ]);
  if (removed.results.length) return 'removed';
  return (still.results[0] as { manages: number }).manages ? 'unknown' : 'signedOut';
}
