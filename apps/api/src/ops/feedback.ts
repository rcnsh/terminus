import type { Env } from '../types.ts';
import { mailName } from '../site/site.ts';
import { isBeta, siteOrigin } from '../origin.ts';
import { m } from '../i18n.ts';
import { mail, sendMail } from './mail.ts';
import { wholeText } from '../text.ts';

export const FEEDBACK_LIMITS = {
  note: 1000,
  contact: 100,
  contextBytes: 16_000,
  appVersion: 20,
  perDay: 10,
};

export const FEEDBACK_KEEP_DAYS = 30;

const PLATFORMS = ['android', 'mac', 'ios', 'web'] as const;
type Platform = (typeof PLATFORMS)[number];
const PLATFORM_NAMES: Record<Platform, string> = { android: 'Android', mac: 'Mac', ios: 'iPhone', web: 'Web' };

export const REASONS = {
  'never-came': 'The bus never came',
  'times-off': 'The times were off',
  'wrong-stop': 'Wrong stop',
  'walk-longer': 'The walk is longer',
  'wrong-class': 'Wrong class',
} as const;
export type Reason = keyof typeof REASONS;

export interface FeedbackInput {
  kind: 'wrong' | 'other';
  reason: Reason | null;
  note: string;
  contact: string | null;
  platform: Platform;
  appVersion: string | null;
  context: string | null;
}

const oneLine = (text: string): string =>
  wholeText(text)
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim();

export function parseFeedback(body: unknown): { ok: true; value: FeedbackInput } | { ok: false; error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const kind = b.kind === 'other' ? b.kind : b.kind === 'wrong' || b.kind === undefined ? 'wrong' : null;
  if (!kind) return { ok: false, error: "kind is 'wrong' or 'other'" };
  const note = typeof b.note === 'string' ? b.note.trim() : '';
  if (note.length > FEEDBACK_LIMITS.note) return { ok: false, error: m().noteTooLong(FEEDBACK_LIMITS.note) };
  const contact = typeof b.contact === 'string' ? oneLine(b.contact) || null : null;
  if (contact && contact.length > FEEDBACK_LIMITS.contact) return { ok: false, error: m().contactTooLong(FEEDBACK_LIMITS.contact) };
  const platform = PLATFORMS.find((p) => p === b.platform);
  const appVersion = typeof b.appVersion === 'string' ? b.appVersion.trim().slice(0, FEEDBACK_LIMITS.appVersion) || null : null;
  let reason: Reason | null = null;
  if (b.reason !== undefined && b.reason !== null) {
    if (kind !== 'wrong' || typeof b.reason !== 'string' || !Object.hasOwn(REASONS, b.reason))
      return { ok: false, error: 'reason is not one of the choices' };
    reason = b.reason as Reason;
  }
  if (!note && !reason) return { ok: false, error: 'say what went wrong' };
  if (!platform) return { ok: false, error: "platform is 'android', 'mac', 'ios' or 'web'" };
  let context: string | null = null;
  if (b.context !== undefined && b.context !== null) {
    if (typeof b.context !== 'object') return { ok: false, error: 'context is the answer object' };
    context = JSON.stringify(b.context);
    if (new TextEncoder().encode(context).length > FEEDBACK_LIMITS.contextBytes) return { ok: false, error: 'context is too large' };
  }
  return { ok: true, value: { kind, reason, note, contact, platform, appVersion, context } };
}

export async function saveFeedback(
  db: D1Database,
  userId: string,
  tokenHash: string,
  f: FeedbackInput,
  nowMs: number,
): Promise<string | null> {
  const id = crypto.randomUUID();
  const saved = await db
    .prepare(
      `INSERT INTO feedback (id, user_id, created, kind, reason, note, reply_to, contact_session, platform, app_version, context)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM feedback WHERE user_id = ? AND created > ?) < ? RETURNING id`,
    )
    .bind(
      id,
      userId,
      nowMs,
      f.kind,
      f.reason,
      f.note,
      f.contact,
      f.contact ? tokenHash : null,
      f.platform,
      f.appVersion,
      f.context,
      userId,
      nowMs - 86_400_000,
      FEEDBACK_LIMITS.perDay,
    )
    .first<{ id: string }>();
  return saved ? id : null;
}

export function summarize(context: string | null): string {
  if (!context) return 'no answer attached';
  try {
    const a = JSON.parse(context) as { label?: string; stop?: { name?: string }; quality?: string };
    const what = typeof a.label === 'string' ? a.label : '';
    const where = a.stop?.name ? ` at ${a.stop.name}` : '';
    return `${what}${where}${a.quality ? ` (${a.quality})` : ''}`.trim() || 'an answer';
  } catch {
    return 'an answer';
  }
}

export const OPERATOR_MAILS_PER_DAY = 50;

export async function mailFeedback(env: Env, id: string, f: FeedbackInput, nowMs: number): Promise<void> {
  if (!env.EMAIL || !env.EMAIL_FROM || !env.ALERT_EMAIL) return;
  const sentKey = `feedback:mailed:${new Date(nowMs + 8 * 3_600_000).toISOString().slice(0, 10)}`;
  const sent = Number((await env.KV.get(sentKey).catch(() => null)) ?? 0);
  if (sent >= OPERATOR_MAILS_PER_DAY) return;
  await env.KV.put(sentKey, String(sent + 1), { expirationTtl: 2 * 86_400 }).catch(() => {});
  const what = f.kind === 'wrong' ? 'A wrong answer' : 'Feedback';
  const details = [...(f.note ? ['Their note'] : []), ...(f.context ? [f.note ? 'the answer they saw' : 'The answer they saw'] : [])];
  const onDashboard = `${details.length > 1 ? `${details.join(' and ')} are` : `${details[0] ?? 'It'} is`} on the dashboard`;
  const text = [
    `${what} on ${f.platform}${f.appVersion ? ` ${f.appVersion}` : ''}, ${new Date(nowMs).toISOString()}.`,
    '',
    ...(f.reason ? [`What was wrong: ${REASONS[f.reason]}`, ''] : []),
    `Report ${id}. ${onDashboard}: ${siteOrigin(env)}/admin`,
  ].join('\n');
  const subject = `terminus ${f.kind === 'wrong' ? 'wrong answer' : 'feedback'}${f.reason ? `: ${REASONS[f.reason]}` : ''}`;
  await sendMail(env, {
    from: { email: env.EMAIL_FROM, name: mailName(env) },
    to: env.ALERT_EMAIL,
    subject,
    text,
    html: await (
      await mail()
    ).feedbackHtml({
      origin: siteOrigin(env),
      beta: isBeta(env),
      id,
      what,
      from: `${PLATFORM_NAMES[f.platform]}${f.appVersion ? ` ${f.appVersion}` : ''}`,
      at: nowMs,
      reason: f.reason ? REASONS[f.reason] : null,
      onDashboard,
    }),
  });
}
