const WAIT = /\bperf +: perf (\w+) (\d+) (cold|warm)(?: (\S+))?\s*$/;
const DISPLAYED = /ActivityTaskManager: Displayed (\S+?)\/\S+ for user \d+: \+(?:(\d+)s)?(\d+)ms/;

const BUILD = /perf build ([0-9a-f]{7,40}(?:\+edits)?)(?![\w+])/;
const OWN_REPORTS = /^\/api\/(timings|errors)\b/;

export const buildIn = (text) => BUILD.exec(text)?.[1] ?? null;

export const refusedIn = (entries) =>
  entries
    .filter((entry) => entry.type === 'request' && !OWN_REPORTS.test(entry.path))
    .filter((entry) => entry.status >= 400 || (entry.error && !entry.aborted))
    .map((entry) => `${entry.method} ${entry.path.split('?')[0]} answered ${entry.status ?? entry.error}`);

export function readLine(line) {
  const wait = WAIT.exec(line);
  if (wait) return { wait: wait[1], ms: Number(wait[2]), temp: wait[3], detail: wait[4] ?? null };
  const shown = DISPLAYED.exec(line);
  if (shown) return { wait: 'displayed', ms: Number(shown[2] ?? 0) * 1_000 + Number(shown[3]), temp: 'cold', detail: shown[1] };
  return null;
}

export const matches = (seen, wanted) =>
  seen.wait === wanted.wait &&
  (wanted.temp === undefined || seen.temp === wanted.temp) &&
  (wanted.detail === undefined || seen.detail === wanted.detail);

export class Waits {
  constructor(now = Date.now) {
    this.now = now;
    this.build = null;
    this.seen = [];
    this.watchers = new Set();
    this.rest = '';
  }

  feed(chunk) {
    const lines = (this.rest + chunk).split('\n');
    this.rest = lines.pop();
    for (const line of lines) {
      this.build = buildIn(line) ?? this.build;
      const seen = readLine(line.trimEnd());
      if (!seen) continue;
      const to = this.now();
      this.seen.push({ ...seen, from: to - seen.ms, to });
      for (const look of this.watchers) look();
    }
  }

  forget() {
    this.seen = [];
  }

  next(wanted, withinMs) {
    return new Promise((done, fail) => {
      const timer = setTimeout(() => {
        this.watchers.delete(look);
        const got = this.seen.map((s) => `${s.wait} ${s.ms} ${s.temp} ${s.detail ?? ''}`.trim()).join(', ');
        fail(new Error(`no ${JSON.stringify(wanted)} within ${withinMs} ms; the app said: ${got || 'nothing'}`));
      }, withinMs);
      const look = () => {
        const seen = this.seen.find((s) => matches(s, { ...wanted, temp: undefined }));
        if (!seen) return;
        clearTimeout(timer);
        this.watchers.delete(look);
        if (matches(seen, wanted)) done(seen);
        else fail(new Error(`${seen.wait} came ${seen.temp}, not ${wanted.temp}`));
      };
      this.watchers.add(look);
      look();
    });
  }
}

export function dexoptStatus(dump, packageName) {
  const after = dump.split(`[${packageName}]`)[1];
  return /\[status=([\w-]+)\]/.exec(after ?? '')?.[1] ?? 'unknown';
}

export const sumOf = (waits, field) => Object.values(waits).reduce((total, wait) => total + wait[field], 0);
