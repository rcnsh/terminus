#!/usr/bin/env node
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLIENTS, LINK_PROFILES, TEMPS, readResults } from './results.mjs';

const naturally = new Intl.Collator('en', { numeric: true }).compare;
const ms = (x) => (x < 1 ? x.toFixed(3) : x < 10 ? x.toFixed(2) : String(Math.round(x)));
const kB = (bytes) => (bytes / 1_000).toFixed(1);
const row = (cells) => `| ${cells.join(' | ')} |`;

export function reportOf(results) {
  const latest = new Map();
  for (const r of [...results].sort((a, b) => a.date.localeCompare(b.date)))
    latest.set([r.client, r.path.id, r.profile, r.temp].join(' '), r);
  const sections = [];
  for (const profile of LINK_PROFILES) {
    for (const temp of TEMPS) {
      const here = [...latest.values()].filter((r) => r.profile === profile && r.temp === temp);
      if (!here.length) continue;
      const clients = CLIENTS.filter((client) => here.some((r) => r.client === client));
      const paths = [...new Map(here.map((r) => [r.path.id, r.path.name]))].sort(([a], [b]) => naturally(a, b));
      const cell = (id, client) => {
        const r = here.find((x) => x.path.id === id && x.client === client);
        return r ? `${ms(r.median)} / ${ms(r.p90)} (${r.requests} req, ${kB(r.bytes)} kB)` : '';
      };
      sections.push(
        [
          `### ${profile}, ${temp}`,
          '',
          row(['Path', ...clients]),
          row(['---', ...clients.map(() => '---')]),
          ...paths.map(([id, name]) => row([id.includes(name) ? id : `${id} ${name}`, ...clients.map((client) => cell(id, client))])),
        ].join('\n'),
      );
    }
  }
  return `Median / p90 in ms, then requests and kB per run.\n\n${sections.join('\n\n')}\n`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dirs = process.argv.slice(2);
  process.stdout.write(reportOf(readResults(dirs.length ? dirs : ['build/perf'])));
}
