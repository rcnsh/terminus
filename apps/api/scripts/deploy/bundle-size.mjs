#!/usr/bin/env node

import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_KIB = 2_750;

const BUNDLE = fileURLToPath(new URL('../../.cloudflare/output/v1/workers/default/bundle/', import.meta.url));

export function bundleKib(folder) {
  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && !f.name.endsWith('.map'));
  return Math.ceil(files.reduce((sum, f) => sum + statSync(join(f.parentPath, f.name)).size, 0) / 1024);
}

export function verdict(kib, max = MAX_KIB) {
  if (!kib) return { ok: false, says: 'no Worker bundle: run cf deploy --dry-run first' };
  if (kib <= max) return { ok: true, says: `Worker bundle: ${kib} KiB of ${max}` };
  return {
    ok: false,
    says: `Worker bundle: ${kib} KiB, over ${max}. Every new isolate loads all of it before its first answer. Find what grew it, or raise MAX_KIB in scripts/deploy/bundle-size.mjs and say why.`,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { ok, says } = verdict(bundleKib(BUNDLE));
  (ok ? console.log : console.error)(says);
  process.exit(ok ? 0 : 1);
}
