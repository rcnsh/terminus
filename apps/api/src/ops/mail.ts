import type { Env } from '../types.ts';
import { within } from '../within.ts';

export const mail = () => import('../site/mail.ts');

export const MAIL_TIMEOUT_MS = 20_000;

export async function sendMail(env: Env, msg: EmailMessageBuilder): Promise<void> {
  if (!env.EMAIL) throw new Error('email sending not configured');
  await within(MAIL_TIMEOUT_MS, env.EMAIL.send(msg), () => new Error('email send timed out'));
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
