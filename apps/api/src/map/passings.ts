import { GRAPH } from '../answer/graph.ts';
import { shapeFor, type RouteShape } from './campus.ts';
import { type DayFile, lineKeys } from './timelapse.ts';

const ARRIVE_BEFORE_M = 25;
const MAX_GAP_MS = 120_000;
const MAX_SPEED_MPS = 20;

interface Passing {
  svc: string;
  plate: string;
  stop: string;
  t: number;
}

function linesOf(day: Pick<DayFile, 'routes' | 'services'>): Map<string, { shape: RouteShape; loop: boolean }> {
  const recorded = lineKeys(day);
  const now = lineKeys(null);
  const out = new Map<string, { shape: RouteShape; loop: boolean }>();
  for (const svc of day.services) {
    const seq = GRAPH.routes?.[svc] ?? [];
    const shape = shapeFor(svc, seq);
    if (!shape || !recorded[svc] || recorded[svc] !== now[svc]) continue;
    const loop = GRAPH.loops?.[svc] ?? (seq.length > 2 && seq[0] === seq[seq.length - 1]);
    out.set(svc, { shape, loop });
  }
  return out;
}

const BACK_M = 500;
const RUN_TO_MOVE = 3;
const WRAP_M = 1200;

export function passingsOf(day: DayFile): Passing[] {
  const lines = linesOf(day);
  const series = new Map<string, { svc: string; plate: string; fixes: [number, number][] }>();
  let t = day.t0;
  for (const s of day.samples) {
    t += s[0];
    const svc = day.services[s[1]];
    if (!lines.has(svc)) continue;
    for (let i = 2; i + 3 < s.length; i += 4) {
      const along = s[i + 3];
      if (along < 0) continue;
      const plate = day.plates[s[i]];
      const key = `${svc}|${plate}`;
      let entry = series.get(key);
      if (!entry) series.set(key, (entry = { svc, plate, fixes: [] }));
      entry.fixes.push([t, along]);
    }
  }
  const out: Passing[] = [];
  for (const { svc, plate, fixes } of series.values()) {
    const { shape, loop } = lines.get(svc)!;
    const total = shape.at.at(-1) ?? 0;
    const stops = loop
      ? shape.stops.slice(0, -1).map((code, k) => ({ code, mark: shape.at[k] }))
      : shape.stops.slice(1).map((code, k) => ({ code, mark: shape.at[k + 1] }));
    const drive = ([t1, a1]: [number, number], [t2, a2]: [number, number]): number | null => {
      const dt = t2 - t1;
      if (dt <= 0 || dt > MAX_GAP_MS) return null;
      let d = a2 - a1;
      if (total > 0 && total - a1 + a2 <= WRAP_M && d < 0) d = loop ? d + total : 0;
      return d < -BACK_M || d / (dt / 1000) > MAX_SPEED_MPS ? null : d;
    };
    let odo = 0;
    let peak = 0;
    const cross = ([t1, a1]: [number, number], d: number, dt: number) => {
      const from = a1 + Math.max(0, peak - odo);
      odo += d;
      peak = Math.max(peak, odo);
      if (d <= 0) return;
      for (const { code, mark } of stops) {
        let target = mark - ARRIVE_BEFORE_M;
        if (loop && total > 0) {
          target = ((target % total) + total) % total;
          if (target <= a1) target += total;
        }
        if (target > from && target <= a1 + d) out.push({ svc, plate, stop: code, t: Math.round(t1 + ((target - a1) / d) * dt) });
      }
    };
    let good: [number, number] | null = null;
    let run: [number, number][] = [];
    for (const fix of fixes) {
      const fromGood = good && drive(good, fix);
      if (good && fromGood != null) {
        cross(good, fromGood, fix[0] - good[0]);
        good = fix;
        run = [];
        continue;
      }
      const last = run.at(-1);
      const fromRun = last ? drive(last, fix) : null;
      if (fromRun == null) {
        run = [fix];
        continue;
      }
      run.push(fix);
      if (run.length < (good && fix[0] - good[0] <= MAX_GAP_MS ? RUN_TO_MOVE : 2)) continue;
      odo = peak = 0;
      for (let k = 1; k < run.length; k++) cross(run[k - 1], drive(run[k - 1], run[k])!, run[k][0] - run[k - 1][0]);
      good = fix;
      run = [];
    }
  }
  return out.sort((a, b) => a.t - b.t);
}
