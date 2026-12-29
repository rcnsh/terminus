import { m } from '../i18n.ts';
import { ACCOUNT_TTL, INSTALLING, type Client, type SessionInfo, devicesOf, hashToken, inUse, live, liveAt, newToken } from './accounts.ts';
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

function deleteIfLast(db: D1Database, tokenHash: string, nowMs: number, replacing: boolean) {
  const eligible = replacing ? `unused IN (0, ${INSTALLING})` : `unused = ${INSTALLING}`;
  return db
    .prepare(
      `DELETE FROM users WHERE id = (SELECT user_id FROM sessions WHERE token_hash = ? AND phone IS NULL AND ${eligible})
          AND NOT EXISTS (SELECT 1 FROM sessions d WHERE d.user_id = users.id AND d.token_hash != ?
            AND d.phone IS NULL AND d.unused IN (0, ${INSTALLING}) AND ${live('d')})
        RETURNING id`,
    )
    .bind(tokenHash, tokenHash, ...liveAt(nowMs));
}

const leaving = (db: D1Database, tokenHash: string, nowMs: number): D1PreparedStatement[] => [
  deleteIfLast(db, tokenHash, nowMs, true),
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash),
];

const deletedUser = ({ results }: D1Result): string | null => (results as { id: string }[])[0]?.id ?? null;

export async function unpair(db: D1Database, tokenHash: string, nowMs: number, discard: boolean) {
  const results = await db.batch([
    ...(discard ? [deleteIfLast(db, tokenHash, nowMs, false)] : []),
    db
      .prepare(
        `DELETE FROM sessions WHERE token_hash = ?
         AND (${discard ? 'unused != 0' : 'unused = 1'} OR phone IS NOT NULL OR EXISTS (
           SELECT 1 FROM sessions d WHERE d.user_id = sessions.user_id AND d.token_hash != sessions.token_hash AND ${inUse('d')}
         ))`,
      )
      .bind(tokenHash, ...liveAt(nowMs)),
    db.prepare('SELECT 1 FROM sessions WHERE token_hash = ?').bind(tokenHash),
  ]);
  return { refused: results.at(-1)!.results.length !== 0, deleted: discard ? deletedUser(results[0]) : null };
}

export async function leave(db: D1Database, tokenHash: string, nowMs: number): Promise<string | null> {
  const [gone] = await db.batch(leaving(db, tokenHash, nowMs));
  return deletedUser(gone);
}

export async function endReplaced(db: D1Database, { user, tokenHash, replaces }: SessionInfo, nowMs: number): Promise<string | null> {
  if (replaces === null) return null;
  const [gone] = await db.batch([
    ...leaving(db, replaces, nowMs),
    db
      .prepare('DELETE FROM sessions WHERE replaces = ? AND token_hash != ? AND (unused = 1 OR user_id = ?)')
      .bind(replaces, tokenHash, user.id),
    db.prepare('UPDATE sessions SET replaces = NULL WHERE token_hash = ?').bind(tokenHash),
  ]);
  return deletedUser(gone);
}

export async function deleteAccount(db: D1Database, { user, tokenHash }: SessionInfo): Promise<string | null> {
  const [gone] = await db.batch([
    db.prepare(`DELETE FROM users WHERE id = ? AND ${MANAGES} RETURNING id`).bind(user.id, tokenHash, user.id),
  ]);
  return deletedUser(gone);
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

const PHONES = ['ios', 'android'];

export const isPhone = (client: Client): boolean => PHONES.includes(client.platform ?? '') && !isWatch(client);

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

const UNCLAIMED = `EXISTS (SELECT 1 FROM sessions u WHERE u.user_id = p.user_id AND u.replaces = ? AND ${live('u')})`;

const CLAIM_MS = 60_000;

function reclaimPlace(
  db: D1Database,
  nowMs: number,
  fullSetup: string,
  params: (string | number | null)[],
  watch = false,
): D1PreparedStatement {
  const phone = watch ? 'IS NOT NULL' : 'IS NULL';
  return db
    .prepare(
      `DELETE FROM sessions WHERE unused = 1 AND phone ${phone} AND (user_id, COALESCE(replaces, token_hash)) IN (
       SELECT d.user_id, COALESCE(d.replaces, d.token_hash) FROM sessions d
        WHERE d.user_id = (${fullSetup}) AND d.phone ${phone} AND ${live('d')}
        GROUP BY d.user_id, COALESCE(d.replaces, d.token_hash)
       HAVING MIN(d.unused) = 1 AND MAX(d.last_seen) <= ?
        ORDER BY MAX(d.last_seen) LIMIT 1
     )`,
    )
    .bind(...params, ...liveAt(nowMs), nowMs - CLAIM_MS);
}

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
  const [, joined] = await db.batch([
    reclaimPlace(db, nowMs, `SELECT p.user_id FROM ${codeFor(watch)} AND NOT (${room})`, [...usable, ...most], watch),
    db
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, kind, name, created, last_seen, expires, platform, client, phone, replaces, unused)
         SELECT ?, p.user_id, ?, ?, ?, ?, ?, ?, ?, ${watch ? 'p.maker' : 'NULL'}, ?, 1 FROM ${codeFor(watch)} AND ${room} RETURNING user_id`,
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
  ]);
  if (joined.results.length) return { token };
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
  const issuer = `sessions t WHERE t.restore_hash = ? AND t.unused = 0 AND ${live('t')}`;
  const usable = [given, ...liveAt(nowMs)];
  const [, , joined] = await db.batch([
    db
      .prepare(`DELETE FROM sessions WHERE user_id = (SELECT t.user_id FROM ${issuer}) AND restored_with = ? AND unused = 1`)
      .bind(...usable, given),
    reclaimPlace(db, nowMs, `SELECT t.user_id FROM ${issuer} AND ${devicesOf('t.user_id')} >= ?`, [
      ...usable,
      ...liveAt(nowMs),
      MAX_DEVICES,
    ]),
    db
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, kind, name, created, last_seen, platform, client, restore_hash, restored_with, unused)
         SELECT ?, t.user_id, 'device', ?, ?, ?, ?, ?, ?, ?, 1 FROM ${issuer} AND ${devicesOf('t.user_id')} < ? RETURNING user_id`,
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
  installing?: true;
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
              s.last_seen AS lastSeen, s.unused
         FROM sessions s LEFT JOIN sessions k ON k.token_hash = s.phone
        WHERE s.user_id = ? AND (s.unused = 0 OR (s.unused = ${INSTALLING} AND s.last_seen <= ?)) AND ${live('s')} AND (s.phone IS NULL OR ${live('k')}) ORDER BY s.created, s.rowid`,
    )
    .bind(userId, nowMs - CLAIM_MS, ...liveAt(nowMs), ...liveAt(nowMs))
    .all<Named & { id: string; phone: string | null; created: number; lastSeen: number; unused: number }>();
  return results.map((d) => ({
    id: d.id,
    name: deviceLabel(d, d.phone !== null),
    platform: platformOf(d),
    watch: d.phone !== null,
    phone: d.phone,
    created: d.created,
    lastSeen: d.lastSeen,
    current: currentHash.startsWith(d.id),
    ...(d.unused === INSTALLING ? { installing: true as const } : {}),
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
