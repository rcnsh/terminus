import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FEWEST_RUNS } from './results.mjs';
import { StopTaking, takeRuns, wholePaths } from './runs.mjs';

const SINGAPORE_AHEAD_MS = 8 * 3_600_000;
const LAST_SAME_CARD_MIN = 23 * 60;

export function sameCardAt(ms) {
  const at = new Date(ms + SINGAPORE_AHEAD_MS);
  return at.getUTCHours() * 60 + at.getUTCMinutes() <= LAST_SAME_CARD_MIN;
}

export function sameDayAt(ms, agoMin) {
  const at = new Date(ms + SINGAPORE_AHEAD_MS);
  return at.getUTCHours() * 60 + at.getUTCMinutes() >= agoMin;
}

export class KeptRuns {
  constructor(dir, { commit, build }) {
    this.dir = join(dir, 'ios-runs', `${commit}-${build}`);
  }

  file({ profile, name, temp }) {
    return join(this.dir, `${profile}-${name}-${temp}.json`);
  }

  of(job) {
    const file = this.file(job);
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  }

  keep(job, parts) {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.file(job), JSON.stringify(parts));
  }
}

export async function takeJob({ job, runs, visit, canary, kept, say, isOver = () => false }) {
  let over = null;
  const visitOnce = async (missing) => {
    try {
      return await visit(missing);
    } catch (err) {
      if (!isOver(err)) throw err;
      over = err;
      throw new StopTaking(err.message);
    }
  };
  const keep = (parts) => kept.keep(job, parts);
  let took;
  try {
    took = await takeRuns({ runs, visit: visitOnce, canary, say, kept: kept.of(job), save: keep });
  } catch (err) {
    if (over) return { over, why: over.message };
    throw err;
  }
  const { parts, why } = took;
  if (parts.length) keep(parts);
  return { over, why };
}

export function reportOfJobs({ jobs, kept, runs, whys = new Map() }) {
  const [whole, lost] = [[], []];
  for (const job of jobs) {
    const label = `${job.profile} ${job.name} ${job.temp}`;
    const why = whys.get(job) ? `, ${whys.get(job)}` : '';
    const parts = kept.of(job).map((part) => ({ ...part, taken: part.taken.slice(0, runs), why: part.why ?? whys.get(job) ?? null }));
    if (!parts.length) lost.push(`${label}: 0 of ${runs} runs${why}`);
    if (parts.length && runs < FEWEST_RUNS) {
      lost.push(`${label}: a result needs ${FEWEST_RUNS} runs, not ${runs}`);
      continue;
    }
    const sorted = wholePaths(parts, runs);
    whole.push(...sorted.whole.map((path) => ({ ...path, job })));
    lost.push(...sorted.lost.map((path) => `${label}: ${path}`));
  }
  return { whole, lost };
}
