#!/usr/bin/env node

import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GRAPH } from '../../src/answer/graph.ts';
import { withLang } from '../../src/i18n.ts';
import { campusReply } from '../../src/map/campus.ts';
import { profileBody } from '../../src/accounts/saved-classes.ts';
import { DEFAULT_PROFILE } from '../../src/timetable/profile.ts';

export const SETUP_DIR = new URL('../../../../fixtures/setup/', import.meta.url);

export async function setupFiles(graph = GRAPH) {
  const files = { 'profile.json': JSON.stringify(profileBody(DEFAULT_PROFILE, false)) };
  for (const lang of ['en', 'zh']) {
    const { body, etag } = await withLang(lang, () => campusReply(graph));
    files[`campus-${lang}.json`] = body;
    files[`campus-${lang}.etag`] = etag;
  }
  return files;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(SETUP_DIR, { recursive: true });
  for (const [name, text] of Object.entries(await setupFiles())) {
    writeFileSync(new URL(name, SETUP_DIR), text);
    console.log(`fixtures/setup/${name}: ${Buffer.byteLength(text)} bytes`);
  }
}
