import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const CLIENTS = ['web', 'android', 'ios', 'mac', 'api'];
export const LINK_PROFILES = ['wifi', 'slow4g', 'none'];
export const TEMPS = ['cold', 'warm'];
export const FEWEST_RUNS = 10;

const ascending = (runs) => [...runs].sort((a, b) => a - b);

export function median(runs) {
  const sorted = ascending(runs);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function p90(runs) {
  const sorted = ascending(runs);
  return sorted[Math.ceil(sorted.length * 0.9) - 1];
}

const toMicroseconds = (ms) => Math.round(ms * 1_000) / 1_000;
const isNumber = (x) => typeof x === 'number' && Number.isFinite(x);
const isText = (x) => typeof x === 'string' && x !== '';
const isCountOrLeftOut = (x) => x === undefined || (Number.isInteger(x) && x >= 0);

const RULES = {
  client: (x) => CLIENTS.includes(x),
  path: (x) => isText(x?.id) && isText(x?.name),
  profile: (x) => LINK_PROFILES.includes(x),
  temp: (x) => TEMPS.includes(x),
  runs: (x) => Array.isArray(x) && x.length >= FEWEST_RUNS && x.every((ms) => isNumber(ms) && ms > 0),
  median: isNumber,
  p90: isNumber,
  requests: isNumber,
  bytes: isNumber,
  commit: isText,
  date: (x) => !Number.isNaN(Date.parse(x)),
  where: isText,
  notes: (x) => typeof x === 'string',
  retaken: isCountOrLeftOut,
  retried: isCountOrLeftOut,
};

export const problemsIn = (result) => Object.keys(RULES).filter((field) => !RULES[field](result?.[field]));

export function makeResult({ runs, notes = '', date = new Date().toISOString(), ...fields }) {
  const measured = { ...fields, runs, median: median(runs), p90: p90(runs), date, notes };
  const result = {
    ...measured,
    runs: runs.map(toMicroseconds),
    median: toMicroseconds(measured.median),
    p90: toMicroseconds(measured.p90),
  };
  const bad = [...new Set([...problemsIn(measured), ...problemsIn(result)])];
  if (bad.length) throw new Error(`${fields.client} ${fields.path?.id}: bad or missing ${bad.join(', ')}`);
  return result;
}

export class SteadySpeed {
  constructor({ yardstick, slack = 1.1, mostRetakes = 20_000 }) {
    Object.assign(this, { yardstick, slack, retakesLeft: mostRetakes, taken: [] });
    this.fullSpeedMs = Math.min(...Array.from({ length: 1_000 }, yardstick));
    this.wasFull = this.isFull();
  }

  isFull() {
    const ms = this.yardstick();
    this.fullSpeedMs = Math.min(this.fullSpeedMs, ms);
    const full = ms <= this.fullSpeedMs * this.slack;
    if (full) this.taken.push(ms);
    return full;
  }

  async take(measure) {
    for (;;) {
      const startedFull = this.wasFull;
      const measured = await measure();
      this.wasFull = this.isFull();
      if (startedFull && this.wasFull) return measured;
      if (this.retakesLeft-- <= 0) throw new Error('the processor never stayed at full speed: close what else is running and try again');
    }
  }

  get yardstickMs() {
    return toMicroseconds(median(this.taken));
  }
}

export function writeResults(dir, name, results) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.json`);
  writeFileSync(file, `${JSON.stringify(results, null, 2)}\n`);
  return file;
}

export function readResults(dirs) {
  return dirs.flatMap((dir) =>
    readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .sort()
      .flatMap((name) => {
        const results = [JSON.parse(readFileSync(join(dir, name), 'utf8'))].flat();
        for (const result of results) {
          const bad = problemsIn(result);
          if (bad.length) throw new Error(`${join(dir, name)}: bad or missing ${bad.join(', ')}`);
        }
        return results;
      }),
  );
}
