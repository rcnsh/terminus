import type { Env } from './types.ts';
import type { Limit } from './routes.ts';
import { clientKey, json } from './http.ts';

interface Rule {
  limiter: 'RL_PUBLIC' | 'RL_AUTH' | 'RL_ANON' | 'RL_ANON_IP' | 'RL_PAIR';
  key: string;
  shared?: true;
  waitS?: number;
  says: { error: string };
}

const TOO_MANY_REQUESTS = { error: 'too many requests, slow down' };
const TOO_MANY_ATTEMPTS = { error: 'too many attempts, try again in a minute' };

const RULES: Record<Limit, Rule> = {
  ip: { limiter: 'RL_PUBLIC', key: 'pub', says: TOO_MANY_REQUESTS },
  login: { limiter: 'RL_AUTH', key: 'login', says: TOO_MANY_ATTEMPTS },
  code: { limiter: 'RL_AUTH', key: 'code', says: TOO_MANY_ATTEMPTS },
  anon: { limiter: 'RL_ANON_IP', key: 'anon', says: TOO_MANY_ATTEMPTS },
  everyAnon: { limiter: 'RL_ANON', key: 'anon:global', shared: true, says: { error: 'terminus is busy, try again in a minute' } },
  appStart: { limiter: 'RL_AUTH', key: 'appstart', says: TOO_MANY_ATTEMPTS },
  appPoll: { limiter: 'RL_PUBLIC', key: 'poll', waitS: 10, says: TOO_MANY_REQUESTS },
  appCode: { limiter: 'RL_AUTH', key: 'appcode', says: TOO_MANY_ATTEMPTS },
  approve: { limiter: 'RL_AUTH', key: 'approve', says: TOO_MANY_ATTEMPTS },
  pair: { limiter: 'RL_AUTH', key: 'pair', says: TOO_MANY_ATTEMPTS },
  everyPair: { limiter: 'RL_PAIR', key: 'pair:global', shared: true, says: { error: 'pairing is busy, try again in a minute' } },
  badToken: { limiter: 'RL_AUTH', key: 'badtoken', says: TOO_MANY_ATTEMPTS },
};

export const retryAfter = (seconds = 60): Record<string, string> => ({ 'retry-after': String(seconds) });

export async function refuses(limiter: RateLimit | undefined, key: string): Promise<boolean> {
  return limiter ? !(await limiter.limit({ key })).success : false;
}

export async function overLimit(env: Env, req: Request, name: Limit): Promise<Response | null> {
  const { limiter, key, shared, waitS, says } = RULES[name];
  return (await refuses(env[limiter], shared ? key : `${key}:${clientKey(req)}`)) ? json(says, 429, retryAfter(waitS)) : null;
}
