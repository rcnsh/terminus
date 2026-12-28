import { calendarThrough, sgtDate, sgtMidnight, termDay } from '../../apps/api/src/timetable/calendar.ts';
import { TEMPS } from './results.mjs';

export const NO_FIX = '.nofix';
export const SERVICES = ['D2', 'A1', 'K', 'R1'];
export const serviceFor = (run) => SERVICES[run % SERVICES.length];

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export function teachingWednesday(nowMs) {
  const today = sgtDate(nowMs);
  const last = sgtMidnight(calendarThrough());
  for (let at = sgtMidnight(today) + DAY_MS; at <= last; at += DAY_MS) {
    const { kind, semester, holiday } = termDay(at);
    const noon = new Date(at + 20 * HOUR_MS);
    if (noon.getUTCDay() === 3 && kind === 'instructional' && semester <= 2 && !holiday) return new Date(at + 10 * HOUR_MS).toISOString();
  }
  throw new Error(`apps/api/data/calendar.json has no teaching Wednesday after ${today}: run apps/api/scripts/data/fetch_calendar.py`);
}

const firstLine = (err) => String(err?.message ?? err).split('\n')[0] || 'it failed and gave no reason';

const FAILS_BEFORE_GIVING_UP = 3;

export class Steps {
  constructor({ noFix = false, onBroken = async () => {} } = {}) {
    Object.assign(this, { suffix: noFix ? NO_FIX : '', onBroken, gaveUp: new Map(), fails: new Map() });
    this.begin();
    this.newPage();
  }

  begin() {
    Object.assign(this, { items: [], skipped: [], failed: null });
  }

  newPage() {
    this.spoiledBy = null;
    this.stoppedAt = null;
  }

  crashed(err) {
    this.spoiled(`the page crashed (${firstLine(err)})`);
  }

  spoiled(why) {
    this.spoiledBy ??= why;
  }

  async take(id, measure) {
    const name = `${id}${this.suffix}`;
    if (this.gaveUp.has(name)) this.stoppedAt ??= name;
    if (this.stoppedAt) {
      this.skipped.push(name);
      return;
    }
    try {
      const taken = await measure();
      if (this.spoiledBy) throw new Error(this.spoiledBy);
      this.items.push({ id: name, ...taken });
    } catch (err) {
      this.stoppedAt = name;
      this.failed = { name, why: this.spoiledBy ?? firstLine(err) };
      await this.onBroken(name);
    }
  }

  finish({ stalled = false, warming = false } = {}) {
    const { items, skipped, failed } = this;
    this.begin();
    if (failed) {
      const fails = (this.fails.get(failed.name) ?? 0) + (stalled ? 0 : 1);
      this.fails.set(failed.name, fails);
      if (stalled || fails < FAILS_BEFORE_GIVING_UP)
        throw Object.assign(new Error(`${failed.name}: ${failed.why}`), { failedPath: failed.name });
      this.gaveUp.set(failed.name, failed.why);
      skipped.unshift(failed.name);
    }
    if (!warming) this.fails.clear();
    return [...items, ...skipped.map((id) => ({ id, why: this.gaveUp.get(id) ?? `${skipped[0]} came first and was not measured` }))];
  }
}

export function answered(response) {
  const status = response?.status();
  if (status !== 200 && status !== 304) throw new Error(`the page answered ${status ?? 'nothing'}`);
}

export function refused(failed, { signedOut = false }) {
  const bad = failed.find(({ status, path }) => !(signedOut && status === 401 && /^\/api\/me(\/|$)/.test(path)));
  return bad ? `${bad.path} answered ${bad.status}` : null;
}

export function painted(lcp) {
  if (!(lcp > 0)) throw new Error('nothing was painted');
  return lcp;
}

export function sumOfWaits(waits) {
  const spans = Object.values(waits);
  const sum = (field) => spans.reduce((total, wait) => total + wait[field], 0);
  return {
    ms: sum('ms'),
    requests: sum('requests'),
    bytes: sum('bytes'),
    blocked: sum('blocked'),
    cls: spans.at(-1).cls,
    waits,
    spans,
  };
}

const COLD_SHARDS = {
  wifi: { 'app.nofix': 3 },
  slow4g: { firstRun: 2, app: 2, 'firstRun.nofix': 2, 'app.nofix': 3 },
};
const SLOWEST_FIRST = ['app.nofix', 'app', 'app.old', 'firstRun.nofix', 'firstRun', 'landing', 'map', 'map.ahead'];
const ALONE = ['map', 'map.ahead'];
const COLD_ONLY = ['map.ahead'];

export const neverTimed = ({ groups, temps }) => (temps.includes('cold') ? [] : groups.filter((group) => COLD_ONLY.includes(group)));

export function jobsFor({ profile, temps, groups, runs }) {
  const jobs = temps.flatMap((temp) =>
    groups.flatMap((group) => {
      if (temp !== 'cold' && COLD_ONLY.includes(group)) return [];
      const shards = (temp === 'cold' && COLD_SHARDS[profile][group]) || 1;
      let firstRun = 1;
      return Array.from({ length: shards }, (_, shard) => {
        const job = { profile, group, temp, shard, firstRun, runs: Math.floor(runs / shards) + (shard < runs % shards ? 1 : 0) };
        firstRun += job.runs;
        return job;
      });
    }),
  );
  jobs.sort((a, b) => SLOWEST_FIRST.indexOf(a.group) - SLOWEST_FIRST.indexOf(b.group));
  return { together: jobs.filter((job) => !ALONE.includes(job.group)), alone: jobs.filter((job) => ALONE.includes(job.group)) };
}

export const USUAL_GROUPS = ['landing', 'firstRun', 'app', 'app.old', 'map', 'firstRun.nofix', 'app.nofix'];

const sameSet = (a, b) => a.every((x) => b.includes(x)) && b.every((x) => a.includes(x));

export function resultsName({ profile, groups, temps }) {
  const usual = sameSet(groups, USUAL_GROUPS) && sameSet(temps, TEMPS);
  return `web-${profile}${usual ? '' : `-${[...groups, ...temps].join('-')}`}`;
}
