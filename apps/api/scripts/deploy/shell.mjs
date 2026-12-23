import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export function shellPaths(worker) {
  const list = /const SHELL_FILES = \[([\s\S]*?)\];/.exec(worker)?.[1];
  const zh = /const ZH = '([^']+)'/.exec(worker)?.[1];
  if (!list || !zh) throw new Error('sw.js no longer lists SHELL_FILES and ZH the way shell.mjs reads them');
  return [...[...list.matchAll(/'([^']+)'/g)].map((m) => m[1]), zh];
}

const PUBLIC = new URL('../../../web/public/', import.meta.url);

export const shellHash = (body) => createHash('sha256').update(body).digest('hex').slice(0, 16);

export function shellHashes(folder = PUBLIC) {
  const read = (path) => readFileSync(new URL(path.replace(/^\//, '').replace(/\/$/, '/index.html'), folder));
  return shellPaths(read('/sw.js').toString())
    .map((path) => shellHash(read(path)))
    .join(' ');
}
