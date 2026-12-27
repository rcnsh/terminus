import type { Env } from '../types.ts';
import { evenIfAbandoned } from '../afterwards.ts';
import { mailName } from '../site/site.ts';
import { isBeta, linkOrigin } from '../origin.ts';
import {
  type Client,
  type Live,
  type User,
  ACCOUNT_TTL,
  addEmailTo,
  anonymousGone,
  hasSetup,
  hashToken,
  keepPins,
  inboxKey,
  loadProfileJson,
  mailHashes,
  profileFits,
  codesLeft,
  CODES_LEFT,
  countGuess,
  handOver,
  newEmailCode,
  newToken,
  profileFor,
  mail,
  sendMail,
  sessionFor,
  userFor,
  valueOf,
  whileLive,
  withPins,
} from './accounts.ts';
import { type Asked, appAddress, behindTheReply, inboxFullUntil, noteRefused, takeEmail } from './mailshare.ts';
import { m } from '../i18n.ts';

export const LOGIN_TTL = {
  requestMs: 15 * 60_000,
  codeTries: ACCOUNT_TTL.codeTries,
  heldMs: 6 * 3_600_000,
} as const;

const heldKey = async (email: string) => `held:${await hashToken(inboxKey(email))}`;

export async function holdAppLogins(env: Env, email: string): Promise<void> {
  await env.KV.put(await heldKey(email), '1', { expirationTtl: LOGIN_TTL.heldMs / 1000 }).catch(() => {});
}

export const HOLD_AGAIN_MS = 1_500;
const HOLD_STAYS = 'the hold after “This wasn’t me” was not deleted with its account and stays up to 6 hours';

export async function forgetHold(env: Env, email: string): Promise<void> {
  const key = await heldKey(email);
  const again = async () => {
    await new Promise((r) => setTimeout(r, HOLD_AGAIN_MS));
    await env.KV.delete(key);
  };
  await env.KV.delete(key).catch(() =>
    behindTheReply(again, (err) => console.error(HOLD_STAYS, err instanceof Error ? err.name : typeof err)),
  );
}

export interface StartInput {
  email: string;
  name: string;
  client: Client;
  anonUserId: string | null;
}

export interface Started {
  request: string;
  poll: string;
  match: number;
  expires: number;
}

function randomMatch(): number {
  return 10 + (crypto.getRandomValues(new Uint32Array(1))[0] % 90);
}

const noRoom = (fullUntil: number, atMs: number): 'cooldown' | { fullForMs: number } =>
  fullUntil > atMs ? { fullForMs: fullUntil - atMs } : 'cooldown';

export async function startAppLogin(
  env: Env,
  db: D1Database,
  input: StartInput,
  origin: string,
): Promise<Started | { fullForMs: number } | 'cooldown' | 'busy' | 'spent' | 'held'> {
  const nowMs = Date.now();
  const { email } = input;
  const inbox = inboxKey(email);
  const [holdKey, hashes] = await Promise.all([heldKey(email), mailHashes(email)]);
  const [held, address] = await Promise.allSettled([
    env.KV.get(holdKey).catch(() => null),
    appAddress(env, db, email, inbox, hashes, nowMs),
  ]);
  if (valueOf(held)) return 'held';
  const { blocked, room, known, day_left, full_until } = valueOf(address)!;
  if (!room) return noRoom(full_until, nowMs);
  const share = known ? 'app-known' : 'app';
  if (!known && !day_left) {
    noteRefused(env, db, share, nowMs);
    return 'spent';
  }

  const id = crypto.randomUUID();
  const poll = newToken();
  const link = newToken();
  const code = newEmailCode();
  const match = randomMatch();
  const [poll_hash, link_hash, code_hash] = await Promise.all([poll, link, code].map(hashToken));
  const asked: Asked = {
    table: 'login_requests',
    key: 'id',
    id,
    hashes,
    row: {
      id,
      email,
      poll_hash,
      link_hash,
      code_hash,
      match,
      device_name: input.name,
      platform: input.client.platform,
      anon_user_id: input.anonUserId,
      status: blocked ? 'blocked' : 'pending',
    },
    lifeMs: LOGIN_TTL.requestMs,
    sends: !blocked,
  };
  const { got, at } = await takeEmail(env, db, share, asked);
  if (got === 'cooldown') return noRoom(await inboxFullUntil(db, hashes, at), at);
  if (got !== 'taken') return got === 'failed' ? 'busy' : got;
  if (!blocked) {
    const send = () => sendApproval(env, email, input.name, code, `${origin}/auth/approve?r=${link}`, origin);
    await handOver(env, db, share, asked, at, send);
  }
  return { request: id, poll, match, expires: at + LOGIN_TTL.requestMs };
}

export function mailDevice(name: string): string {
  const words = name.trim().split(/\s+/);
  const n = words.findIndex((w) => /\d/.test(w));
  return (n < 0 ? words : words.slice(0, n)).join(' ');
}

async function sendApproval(env: Env, email: string, device: string, code: string, link: string, origin: string): Promise<void> {
  const site = new URL(origin).host;
  const t = m();
  device = mailDevice(device) || t.aDevice;
  const why = t.codeWhyApp(site, device);
  await sendMail(env, {
    from: { email: env.EMAIL_FROM!, name: mailName(env) },
    to: email,
    subject: t.codeSubject(code),
    text: `${t.codeIs(code)}

${t.codeTypeApp(device)}

${t.codeOtherDeviceText(device)}
${link}

${why}`,
    html: await (await mail()).signInHtml({ origin: linkOrigin(env), beta: isBeta(env), code, link, device, why }),
  });
}

const WAITING_REQUEST = "SELECT code_hash, code_tries FROM login_requests WHERE id = ? AND status IN ('pending', 'blocked')";

export type EnteredCode = 'approved' | 'wrong' | 'denied' | 'cancelled' | 'expired';

export async function enterCode(db: D1Database, id: string, poll: string, code: string, nowMs: number): Promise<EnteredCode> {
  const row = await db
    .prepare('SELECT email, poll_hash, status, expires, code_tries FROM login_requests WHERE id = ?')
    .bind(id)
    .first<{ email: string; poll_hash: string; status: string; expires: number; code_tries: number }>();
  if (!row || row.poll_hash !== (await hashToken(poll)) || row.expires < nowMs) return 'expired';
  if (row.status !== 'pending' && row.status !== 'blocked') return decidedAs(row);
  const [codeHash, address] = await Promise.all([hashToken(code), hashToken(row.email)]);
  const [, tried] = await db.batch<{ status: string }>([
    countGuess(db, address, nowMs, WAITING_REQUEST, [codeHash, id, LOGIN_TTL.codeTries]),
    db
      .prepare(
        `UPDATE login_requests SET code_tries = code_tries + 1, status = CASE
           WHEN status = 'pending' AND code_hash = ? AND ${CODES_LEFT} THEN 'approved'
           WHEN code_tries + 1 >= ? THEN 'denied' ELSE status END
         WHERE id = ? AND code_tries < ? AND status IN ('pending', 'blocked') RETURNING status`,
      )
      .bind(codeHash, ...codesLeft(address, nowMs), LOGIN_TTL.codeTries, id, LOGIN_TTL.codeTries),
  ]);
  const status = tried.results[0]?.status;
  if (status) return status === 'approved' || status === 'denied' ? status : 'wrong';
  return decidedAs(
    await db.prepare('SELECT status, code_tries FROM login_requests WHERE id = ?').bind(id).first<{ status: string; code_tries: number }>(),
  );
}

function decidedAs(row: { status: string; code_tries: number } | null): EnteredCode {
  if (row?.status === 'approved') return 'approved';
  if (row?.status !== 'denied') return 'expired';
  return row.code_tries >= LOGIN_TTL.codeTries ? 'denied' : 'cancelled';
}

export interface Approvable {
  device: string;
  created: number;
}

export async function approvable(db: D1Database, link: string, nowMs: number): Promise<Approvable | null> {
  const linkHash = await hashToken(link);
  const row = await db
    .prepare("SELECT device_name, created FROM login_requests WHERE link_hash = ? AND status = 'pending' AND expires >= ?")
    .bind(linkHash, nowMs)
    .first<{ device_name: string; created: number }>();
  if (!row) return null;
  return { device: row.device_name, created: row.created };
}

export async function decide(
  db: D1Database,
  link: string,
  typed: number | null,
  nowMs: number,
): Promise<{ status: 'approved' | 'denied' | 'expired'; email?: string }> {
  const row = await db
    .prepare(
      `UPDATE login_requests SET status = CASE WHEN match = ? THEN 'approved' ELSE 'denied' END
        WHERE link_hash = ? AND status = 'pending' AND expires >= ? RETURNING status, email`,
    )
    .bind(typed ?? -1, await hashToken(link), nowMs)
    .first<{ status: 'approved' | 'denied'; email: string }>();
  return row ? { status: row.status, email: row.email } : { status: 'expired' };
}

export type SignInOutcome = 'created' | 'added-email' | 'signed-in' | 'moved-setup' | 'choose';

export type PollResult =
  | { status: 'pending' | 'denied' | 'expired' }
  | {
      status: 'approved';
      token: string;
      email: string;
      outcome: SignInOutcome;
    };

export async function pollAppLogin(
  db: D1Database,
  id: string,
  poll: string,
  client: Client,
  nowMs: number,
  removed: (userId: string) => Promise<void>,
): Promise<PollResult> {
  const row = await db
    .prepare('SELECT poll_hash, status, expires FROM login_requests WHERE id = ?')
    .bind(id)
    .first<{ poll_hash: string; status: string; expires: number }>();
  if (!row || row.poll_hash !== (await hashToken(poll)) || row.expires < nowMs) return { status: 'expired' };
  if (row.status === 'pending' || row.status === 'blocked') return { status: 'pending' };
  if (row.status !== 'approved') return { status: row.status === 'denied' ? 'denied' : 'expired' };

  const req = await db
    .prepare("SELECT email, device_name, anon_user_id, platform FROM login_requests WHERE id = ? AND status = 'approved'")
    .bind(id)
    .first<{ email: string; device_name: string; anon_user_id: string | null; platform: Client['platform'] }>();
  if (!req) return { status: 'expired' };
  if (!client.platform) client = { ...client, platform: req.platform };

  const existing = await db.prepare('SELECT id, email FROM users WHERE email = ?').bind(req.email).first<User>();
  const anon = req.anon_user_id
    ? await db.prepare('SELECT id FROM users WHERE id = ? AND email IS NULL').bind(req.anon_user_id).first<{ id: string }>()
    : null;

  const live: Live = { sql: "EXISTS (SELECT 1 FROM login_requests WHERE id = ? AND status = 'approved')", params: [id] };
  const work: D1PreparedStatement[] = [];
  let outcome: SignInOutcome;
  if (!existing && anon) {
    work.push(...addEmailTo(db, anon.id, req.email, nowMs, live, id));
    outcome = 'added-email';
  } else if (!existing) {
    work.push(userFor(db, req.email, nowMs, 'app', live));
    outcome = 'created';
  } else {
    outcome = 'signed-in';
    if (anon) {
      const mine = await loadProfileJson(db, anon.id);
      const moves = hasSetup(mine, nowMs);
      const theirs = moves && profileFits(mine) ? await loadProfileJson(db, existing.id) : null;
      if (!moves) {
        work.push(...keepPins(db, existing.id, mine, nowMs, live), ...anonymousGone(db, anon.id, existing.id, live));
      } else if (profileFits(mine) && !hasSetup(theirs, nowMs)) {
        work.push(profileFor(db, existing.id, withPins(mine, theirs), nowMs, live), ...anonymousGone(db, anon.id, existing.id, live));
        outcome = 'moved-setup';
      } else {
        outcome = 'choose';
      }
    }
  }
  const token = newToken();
  const tokenHash = await hashToken(token);
  const removes = anon && (outcome === 'signed-in' || outcome === 'moved-setup') ? anon.id : null;
  let userId: string | undefined;
  try {
    const spending = db.batch([
      ...work,
      sessionFor(db, tokenHash, req.email, 'device', req.device_name, nowMs, client, live),
      db
        .prepare(
          "UPDATE login_requests SET status = 'done' WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?) RETURNING id",
        )
        .bind(id, tokenHash),
    ]);
    userId = await evenIfAbandoned(
      spending.then(async (out) => {
        const made = (out.at(-2)?.results?.[0] as { user_id: string } | undefined)?.user_id;
        if (!made || !out.at(-1)?.results?.length) return undefined;
        if (removes) await removed(removes);
        return made;
      }),
    );
  } catch (err) {
    console.error('app sign-in: could not finish, left for the next poll:', err instanceof Error ? err.message : String(err));
    return { status: 'pending' };
  }
  if (!userId) return { status: 'pending' };
  return { status: 'approved', token, email: req.email, outcome };
}

const STARTED_BY =
  'SELECT u.id FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND u.email IS NULL AND s.paired = 0';

export async function mergeAnonymous(
  db: D1Database,
  into: { user: User; tokenHash: string },
  anonToken: string,
  keep: 'account' | 'device',
  nowMs: number,
): Promise<{ removed: string } | 'joined-before' | 'not-anonymous'> {
  const userId = into.user.id;
  const oldHash = await hashToken(anonToken);
  const answer = `${keep}:${oldHash}`;
  const anon = await db.prepare(STARTED_BY).bind(oldHash).first<{ id: string }>();
  if (anon && anon.id !== userId) {
    const mine = await loadProfileJson(db, anon.id);
    const theirs = keep === 'device' ? await loadProfileJson(db, userId) : null;
    const live: Live = {
      sql: `EXISTS (${STARTED_BY}) AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?)`,
      params: [oldHash, into.tokenHash],
    };
    const [won] = await db.batch([
      whileLive(db, 'UPDATE sessions SET joined = ? WHERE token_hash = ? AND {live} RETURNING joined', [answer, into.tokenHash], live),
      ...(keep === 'account'
        ? keepPins(db, userId, mine, nowMs, live)
        : mine
          ? [profileFor(db, userId, withPins(mine, theirs), nowMs, live)]
          : []),
      ...anonymousGone(db, anon.id, userId, live),
    ]);
    if (won.results.length) return { removed: anon.id };
  }
  const before = await db.prepare('SELECT 1 FROM sessions WHERE token_hash = ? AND joined = ?').bind(into.tokenHash, answer).first();
  return before ? 'joined-before' : 'not-anonymous';
}
