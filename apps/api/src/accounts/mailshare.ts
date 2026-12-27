import type { Env } from '../types.ts';
import { outliveRequest } from '../afterwards.ts';
import { isBeta } from '../origin.ts';
import { inBackground } from '../timing.ts';

export type MailShare = 'known' | 'new' | 'app' | 'app-known';

const KEYS: Record<MailShare, string> = {
  known: 'mail:global',
  new: 'mail:new',
  app: 'mail:app',
  'app-known': 'mail:app-known',
};

export const MAILS_PER_DAY = { stable: 300, beta: 50 } as const;
export const MAILS_PER_MINUTE = 30;
export const MAIL_BUSY_MINUTES = 5;

export const utcDay = (nowMs: number): string => new Date(nowMs).toISOString().slice(0, 10);

export const mailsPerDay = (env: Env, share: MailShare): number =>
  share === 'known' || share === 'app-known' ? Number.MAX_SAFE_INTEGER : isBeta(env) ? MAILS_PER_DAY.beta : MAILS_PER_DAY.stable;

const FULL_FOR_MS = 5_000;
const fullSince = new WeakMap<object, Map<MailShare, number>>();

const lately = (env: Env, share: MailShare, nowMs: number): boolean => {
  const since = env.RL_MAIL && fullSince.get(env.RL_MAIL)?.get(share);
  return since !== undefined && nowMs >= since && nowMs - since < FULL_FOR_MS;
};

function rememberFull(limiter: RateLimit, share: MailShare, nowMs: number): void {
  if (share === 'known' || share === 'app-known') return;
  const shares = fullSince.get(limiter) ?? new Map<MailShare, number>();
  fullSince.set(limiter, shares.set(share, nowMs));
}

export async function takeShare(env: Env, share: MailShare, nowMs: number): Promise<'taken' | 'full' | 'failed'> {
  if (!env.RL_MAIL) return 'taken';
  try {
    const { success } = await env.RL_MAIL.limit({ key: KEYS[share] });
    if (success) return 'taken';
    console.error(`sign-in emails are at their overall limit: ${KEYS[share]}`);
    rememberFull(env.RL_MAIL, share, nowMs);
    return 'full';
  } catch (err) {
    console.error(`sign-in email refused, the limiter failed: ${KEYS[share]}`, err instanceof Error ? err.name : typeof err);
    return 'failed';
  }
}

export function behindTheReply(work: () => Promise<unknown>, failed: (err: unknown) => void): void {
  outliveRequest(inBackground(work).catch(failed));
}

export function noteRefused(env: Env, db: D1Database, share: MailShare, nowMs: number): void {
  behindTheReply(
    async () => {
      const counted = await env.RL_MAIL?.limit({ key: 'mail:refused' }).catch(() => null);
      if (counted?.success === false) return;
      await db
        .prepare(
          `INSERT INTO signin_mail (day, share, refused, refused_at) VALUES (?, ?, 1, ?)
         ON CONFLICT(day, share) DO UPDATE SET refused = refused + 1, refused_at = excluded.refused_at`,
        )
        .bind(utcDay(nowMs), share, nowMs)
        .run();
    },
    (err) => console.error('refused sign-in email not counted', err instanceof Error ? err.name : typeof err),
  );
}

export const MAILS_PER_HOUR = 10;
export const MAIL_AGAIN_MS = 60_000;
export const INBOX_MAIL_KEEP_MS = 3_600_000;
export const UNDECIDED_MS = 30_000;

export interface Hashes {
  address: string;
  inbox: string;
}

const ROOM = `(NOT EXISTS (SELECT 1 FROM inbox_mail WHERE inbox = ? AND inbox_until > ? AND again > ?)
  AND (SELECT COUNT(*) FROM inbox_mail WHERE inbox = ? AND inbox_until > ?) < ?
  AND NOT EXISTS (SELECT 1 FROM inbox_mail WHERE address = ? AND again > ?)
  AND (SELECT COUNT(*) FROM inbox_mail WHERE address = ? AND at > ?) < ?)`;
const roomFor = ({ address, inbox }: Hashes, nowMs: number): unknown[] => {
  const byInbox = [inbox, nowMs, nowMs, inbox, nowMs, MAILS_PER_HOUR];
  const byAddress = [address, nowMs, address, nowMs - INBOX_MAIL_KEEP_MS, MAILS_PER_HOUR];
  return [...byInbox, ...byAddress];
};

const FULL_UNTIL = `MAX(
  COALESCE((SELECT inbox_until FROM inbox_mail WHERE inbox = ? AND inbox_until > ? ORDER BY inbox_until DESC LIMIT 1 OFFSET ?), 0),
  COALESCE((SELECT at + ? FROM inbox_mail WHERE address = ? AND at > ? ORDER BY at DESC LIMIT 1 OFFSET ?), 0))`;
const fullFor = ({ address, inbox }: Hashes, nowMs: number): unknown[] => {
  const byInbox = [inbox, nowMs, MAILS_PER_HOUR - 1];
  const byAddress = [INBOX_MAIL_KEEP_MS, address, nowMs - INBOX_MAIL_KEEP_MS, MAILS_PER_HOUR - 1];
  return [...byInbox, ...byAddress];
};

export const inboxFullUntil = async (db: D1Database, hashes: Hashes, nowMs: number): Promise<number> =>
  (await db
    .prepare(`SELECT ${FULL_UNTIL} AS until`)
    .bind(...fullFor(hashes, nowMs))
    .first<number>('until')) ?? 0;

const UNDER_CAP = 'COALESCE((SELECT sent FROM signin_mail WHERE day = ? AND share = ?), 0) < ?';

export interface Asked {
  table: 'magic_links' | 'login_requests';
  key: 'token_hash' | 'id';
  id: string;
  hashes: Hashes;
  row: Record<string, string | number | null>;
  lifeMs: number;
  sends: boolean;
}

export interface Claim {
  got: 'taken' | 'cooldown' | 'busy' | 'spent' | 'failed';
  at: number;
}

export async function takeEmail(
  env: Env,
  db: D1Database,
  share: MailShare,
  { table, key, id, hashes, row, lifeMs, sends }: Asked,
): Promise<Claim> {
  const at = Date.now();
  if (lately(env, share, at)) {
    noteRefused(env, db, share, at);
    return { got: 'busy', at };
  }
  const day = utcDay(at);
  const stamped = { ...row, created: at, expires: at + lifeMs };
  const columns = Object.keys(stamped);
  const kept = `${sends ? 1 : 0} AND EXISTS (SELECT 1 FROM ${table} WHERE ${key} = ?)`;
  const [claimed, stored] = await db.batch([
    db
      .prepare(`INSERT INTO inbox_mail (id, address, inbox, inbox_until, at, again) SELECT ?, ?, ?, ?, ?, ? WHERE ${ROOM} RETURNING id`)
      .bind(id, hashes.address, hashes.inbox, sends ? at + UNDECIDED_MS : 0, at, at + MAIL_AGAIN_MS, ...roomFor(hashes, at)),
    db
      .prepare(
        `INSERT INTO ${table} (${columns.join(', ')}) SELECT ${columns.map(() => '?').join(', ')}
          WHERE EXISTS (SELECT 1 FROM inbox_mail WHERE id = ?) AND ${UNDER_CAP} RETURNING ${key}`,
      )
      .bind(...Object.values(stamped), id, day, share, mailsPerDay(env, share)),
    db
      .prepare(
        `INSERT INTO signin_mail (day, share, sent) SELECT ?, ?, 1 WHERE ${kept}
         ON CONFLICT(day, share) DO UPDATE SET sent = sent + 1`,
      )
      .bind(day, share, id),
  ]);
  if (!claimed.results.length) return { got: 'cooldown', at };
  const got = stored.results.length ? await takeShare(env, share, at) : null;
  if (got === 'taken') return { got, at };
  await db.batch([
    ...(stored.results.length
      ? [
          db.prepare(`UPDATE signin_mail SET sent = sent - 1 WHERE day = ? AND share = ? AND ${kept}`).bind(day, share, id),
          db.prepare(`DELETE FROM ${table} WHERE ${key} = ?`).bind(id),
        ]
      : []),
    db.prepare('DELETE FROM inbox_mail WHERE id = ?').bind(id),
  ]);
  noteRefused(env, db, share, at);
  if (!got) return { got: 'spent', at };
  return { got: got === 'full' ? 'busy' : got, at };
}

const handedOver = (db: D1Database, id: string, at: number): D1PreparedStatement =>
  db.prepare('UPDATE inbox_mail SET inbox_until = ? WHERE id = ?').bind(at + INBOX_MAIL_KEEP_MS, id);

export function noteSent(db: D1Database, { id }: Asked, at: number): void {
  behindTheReply(
    () => handedOver(db, id, at).run(),
    (err) => console.error('sent email not counted for its inbox', err instanceof Error ? err.name : typeof err),
  );
}

export type Unsent = 'refused' | 'unanswered' | 'late';

export async function notSent(db: D1Database, share: MailShare, { table, key, id }: Asked, why: Unsent, at: number) {
  const mayHaveGone = why === 'unanswered';
  await db.batch([
    db.prepare(`DELETE FROM ${table} WHERE ${key} = ?`).bind(id),
    mayHaveGone ? handedOver(db, id, at) : db.prepare('UPDATE inbox_mail SET inbox_until = 0, again = 0 WHERE id = ?').bind(id),
    db
      .prepare('UPDATE signin_mail SET sent = sent - ?, failed = failed + 1, failed_at = ?, late = late + ? WHERE day = ? AND share = ?')
      .bind(mayHaveGone ? 0 : 1, at, why === 'late' ? 1 : 0, utcDay(at), share),
  ]);
}

export interface FormAddress extends Omit<AppAddress, 'full_until'> {
  rushed: number;
}

const minuteOf = (nowMs: number): number => Math.floor(nowMs / 60_000);
export const busySince = (nowMs: number): number => minuteOf(nowMs) - MAIL_BUSY_MINUTES;

export async function askForm(env: Env, db: D1Database, email: string, inbox: string, hashes: Hashes, nowMs: number): Promise<FormAddress> {
  const out = await db.batch<FormAddress>([
    db.prepare('INSERT INTO form_asks (minute, n) VALUES (?, 1) ON CONFLICT(minute) DO UPDATE SET n = n + 1').bind(minuteOf(nowMs)),
    db
      .prepare(
        `SELECT (SELECT 1 FROM blocklist WHERE email IN (?, ?)) AS blocked, ${ROOM} AS room,
                (SELECT 1 FROM users WHERE email = ?) AS known,
                ${UNDER_CAP} AS day_left,
                EXISTS (SELECT 1 FROM form_asks a LEFT JOIN form_asks b ON b.minute = a.minute - 1
                           WHERE a.minute >= ? AND a.n + COALESCE(b.n, 0) > ?) AS rushed`,
      )
      .bind(
        email,
        inbox,
        ...roomFor(hashes, nowMs),
        email,
        utcDay(nowMs),
        'new',
        mailsPerDay(env, 'new'),
        busySince(nowMs),
        MAILS_PER_MINUTE,
      ),
  ]);
  return out.at(-1)!.results[0];
}

export interface AppAddress {
  blocked: number | null;
  room: number;
  known: number | null;
  day_left: number;
  full_until: number;
}

export const appAddress = (
  env: Env,
  db: D1Database,
  email: string,
  inbox: string,
  hashes: Hashes,
  nowMs: number,
): Promise<AppAddress | null> =>
  db
    .prepare(
      `SELECT (SELECT 1 FROM blocklist WHERE email IN (?, ?)) AS blocked, ${ROOM} AS room,
              (SELECT 1 FROM users WHERE email = ?) AS known, ${UNDER_CAP} AS day_left, ${FULL_UNTIL} AS full_until`,
    )
    .bind(email, inbox, ...roomFor(hashes, nowMs), email, utcDay(nowMs), 'app', mailsPerDay(env, 'app'), ...fullFor(hashes, nowMs))
    .first<AppAddress>();

export interface MailDay {
  share: MailShare;
  sent: number;
  refused: number;
  refused_at: number | null;
  failed: number;
  failed_at: number | null;
  late: number;
}

export const mailOn = (db: D1Database, day: string): D1PreparedStatement =>
  db.prepare('SELECT share, sent, refused, refused_at, failed, failed_at, late FROM signin_mail WHERE day = ? ORDER BY share').bind(day);
