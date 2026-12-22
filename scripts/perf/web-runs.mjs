import { calendarThrough, sgtDate, sgtMidnight, termDay } from '../../apps/api/src/timetable/calendar.ts';

export const NO_FIX = '.nofix';
export const SERVICES = ['D2', 'A1', 'K', 'R1'];
export const serviceFor = (run) => SERVICES[run % SERVICES.length];

export const GROUP_PATHS = {
  landing: ['P10'],
  firstRun: ['P2', 'P1'],
  app: ['P3', 'P3b', 'P4.stops', 'P4.settings', 'P6', 'P4.now', 'P8', 'P4.nearby'],
  map: ['P5', 'P5c', 'P5b'],
  'firstRun.nofix': ['P1'],
  'app.nofix': ['P3b', 'P4.nearby', 'P4.now'],
};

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

const firstLine = (err) => String(err?.message ?? err).split('\n')[0];

export class Steps {
  constructor({ noFix = false, onBroken = async () => {} } = {}) {
    Object.assign(this, { suffix: noFix ? NO_FIX : '', onBroken, taken: {}, broken: new Map() });
    this.newPage();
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

  lose(ids, err) {
    for (const id of ids) {
      const name = `${id}${this.suffix}`;
      if (!this.broken.has(name)) this.broken.set(name, `its browser or link stopped (${firstLine(err)})`);
    }
  }

  async take(id, measure) {
    const name = `${id}${this.suffix}`;
    if (this.broken.has(name)) this.stoppedAt ??= name;
    if (this.stoppedAt) {
      if (!this.broken.has(name)) this.broken.set(name, `${this.stoppedAt} came first and was not measured`);
      return;
    }
    try {
      const taken = await measure();
      if (this.spoiledBy) throw new Error(this.spoiledBy);
      (this.taken[name] ??= []).push(taken);
    } catch (err) {
      this.stoppedAt = name;
      this.broken.set(name, this.spoiledBy ?? firstLine(err));
      await this.onBroken(name);
    }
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

export function merged(parts) {
  const whole = new Map();
  const broken = new Map();
  for (const { profile, temp, taken, broken: lost } of parts) {
    for (const [id, why] of lost) broken.set([profile, temp, id].join(' '), { id, profile, temp, why });
    for (const [id, runs] of Object.entries(taken)) {
      const key = [profile, temp, id].join(' ');
      if (!whole.has(key)) whole.set(key, { id, profile, temp, taken: [] });
      whole.get(key).taken.push(...runs);
    }
  }
  return { measured: [...whole].filter(([key]) => !broken.has(key)).map(([, path]) => path), broken: [...broken.values()] };
}

const COLD_SHARDS = {
  wifi: { 'app.nofix': 3 },
  slow4g: { firstRun: 2, app: 2, 'firstRun.nofix': 2, 'app.nofix': 3 },
};
const SLOWEST_FIRST = ['app.nofix', 'app', 'firstRun.nofix', 'firstRun', 'landing', 'map'];

export function jobsFor({ profile, temps, groups, runs }) {
  const jobs = temps.flatMap((temp) =>
    groups.flatMap((group) => {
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
  return { together: jobs.filter((job) => job.group !== 'map'), alone: jobs.filter((job) => job.group === 'map') };
}
