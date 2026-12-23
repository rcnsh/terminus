import type { Env } from './types.ts';
import { within } from './memo.ts';

export type CopyEnv = Pick<Env, 'KV' | 'DB' | 'KV_COPIES'>;

export const copiesOn = (env: CopyEnv): boolean => env.KV_COPIES === 'on' && Boolean(env.DB && env.KV);

export async function writeCopy(env: CopyEnv, key: string, value: string | null, checkedMs: number): Promise<void> {
  if (!copiesOn(env)) return;
  await env
    .DB!.prepare(
      `INSERT INTO kv_copies (key, value, checked) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, checked = excluded.checked WHERE excluded.checked >= kv_copies.checked`,
    )
    .bind(key, value, checkedMs)
    .run();
}

export async function copyFromKv(env: CopyEnv, keys: string[], nowMs: number): Promise<void> {
  if (!copiesOn(env)) return;
  const done = await Promise.allSettled(keys.map(async (key) => writeCopy(env, key, await env.KV.get(key), nowMs)));
  const failed = done.find((d) => d.status === 'rejected');
  if (failed) throw failed.reason;
}

export const COPIES_COLUMN =
  '(SELECT json_group_object(key, json_array(CAST(checked AS INTEGER), CAST(value AS TEXT))) FROM kv_copies) AS copies';

type Copies = Record<string, [checked: number, value: string | null]>;

const carried = new WeakMap<object, Copies>();

export function carryCopies(env: CopyEnv, json: string | null | undefined): void {
  if (json) carried.set(env.KV, JSON.parse(json) as Copies);
}

export function copied<T>(
  env: CopyEnv,
  key: string,
  nowMs: number,
  maxAgeMs: number,
  read: (value: unknown) => T | undefined,
): T | undefined {
  const copy = copiesOn(env) ? carried.get(env.KV)?.[key] : undefined;
  if (!copy || !within(copy[0], nowMs, maxAgeMs)) return undefined;
  try {
    return read(copy[1] === null ? null : JSON.parse(copy[1]));
  } catch {
    return undefined;
  }
}
