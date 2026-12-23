import type { Env } from './types.ts';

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
