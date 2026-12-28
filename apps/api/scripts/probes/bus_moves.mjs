import { haversineM } from '../../src/geo.ts';

export const BACK_M = 60;
export const AHEAD_M = 100;
export const AHEAD_MPS = 20;

function lengthOf(line) {
  let total = 0;
  for (let i = 1; i < line.length; i++) total += haversineM(line[i - 1][1], line[i - 1][0], line[i][1], line[i][0]);
  return total;
}

export function checkMoves({ routes, rows }, services) {
  const out = [];
  const bad = [];
  for (const svc of services) {
    const { line = [], loop = false } = routes[svc] ?? {};
    const total = lengthOf(line);
    const byBus = new Map();
    for (const r of rows.filter((x) => x.svc === svc)) {
      if (!byBus.has(r.id)) byBus.set(r.id, []);
      byBus.get(r.id).push(r);
    }
    let moves = 0,
      offLine = 0,
      readings = 0,
      maxBack = 0,
      maxRate = 0;
    for (const [id, list] of byBus) {
      let prev = null;
      let seenAt = 0;
      for (const r of list) {
        readings++;
        const unseenS = (r.t - seenAt) / 1000;
        seenAt = r.t;
        if (total > 0 && AHEAD_M + AHEAD_MPS * unseenS >= total / 2) prev = null;
        if (r.along == null) {
          offLine++;
          prev = null;
          continue;
        }
        if (prev && r.along !== prev.along) {
          moves++;
          let gone = r.along - prev.along;
          if (loop && total > 0 && gone < -total / 2) gone += total;
          if (loop && total > 0 && gone > total / 2) gone -= total;
          const dt = (r.t - prev.t) / 1000;
          maxBack = Math.max(maxBack, -gone);
          if (dt > 0) maxRate = Math.max(maxRate, gone / dt);
          if (gone < -BACK_M || gone > AHEAD_M + AHEAD_MPS * dt) {
            bad.push({
              svc,
              bus: id.slice(0, 6),
              at: new Date(r.t).toISOString().slice(11, 19),
              from: Math.round(prev.along),
              to: Math.round(r.along),
              gone: Math.round(gone),
              dt: Math.round(dt),
              colos: prev.colo === r.colo ? r.colo : `${prev.colo} → ${r.colo}`,
            });
          }
        }
        if (!prev || r.along !== prev.along) prev = r;
      }
    }
    out.push(
      `| ${svc} | ${byBus.size} | ${readings} | ${offLine} | ${moves} | ${Math.round(Math.max(0, maxBack))} m | ${maxRate.toFixed(1)} m/s |`,
    );
  }
  return { table: out, bad };
}
