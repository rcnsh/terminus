export const NO_FIX = '.nofix';
export const SERVICES = ['D2', 'A1', 'K', 'R1'];
export const serviceFor = (run) => SERVICES[run % SERVICES.length];

const firstLine = (err) => String(err?.message ?? err).split('\n')[0];

export class Steps {
  constructor({ noFix = false, onBroken = async () => {} } = {}) {
    Object.assign(this, { suffix: noFix ? NO_FIX : '', onBroken, taken: {}, broken: new Map() });
    this.newPage();
  }

  newPage() {
    this.pageError = null;
    this.stoppedAt = null;
  }

  crashed(err) {
    this.pageError ??= firstLine(err);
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
      if (this.pageError) throw new Error(this.pageError);
      (this.taken[name] ??= []).push(taken);
    } catch (err) {
      this.stoppedAt = name;
      this.broken.set(name, this.pageError ? `the page crashed (${this.pageError})` : firstLine(err));
      await this.onBroken(name);
    }
  }
}

export function answered(response) {
  const status = response?.status();
  if (status !== 200 && status !== 304) throw new Error(`the page answered ${status ?? 'nothing'}`);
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
