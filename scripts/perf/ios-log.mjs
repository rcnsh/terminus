import { median, p90 } from './results.mjs';

export function parseMark(message) {
  const [said, metric, ms, start, ...facts] = message.split(' ');
  if (said !== 'perf' || !metric || !Number.isFinite(Number(ms))) return null;
  const { from, until, ...more } = Object.fromEntries(facts.map((fact) => fact.split('=')));
  return { metric, ms: Number(ms), start, from: Number(from), until: Number(until), ...more };
}

export function parseLogLine(line) {
  if (!line.startsWith('{')) return null;
  try {
    return parseMark(JSON.parse(line).eventMessage ?? '');
  } catch {
    return null;
  }
}

export function trafficBetween(entries, from, until) {
  const happened = { requests: 0, connections: 0, bytes: 0 };
  for (const entry of entries) {
    const ended = Date.parse(entry.time);
    if (entry.type === 'connect' && ended >= from && ended <= until) happened.connections++;
    if (entry.type !== 'request') continue;
    const reached = ended - entry.durationMs;
    if (reached < from || reached > until) continue;
    happened.requests++;
    if (ended <= until) happened.bytes += (entry.requestBytes ?? 0) + (entry.responseBytes ?? 0);
  }
  return happened;
}

export function startedAs(mark, temp) {
  if (mark.start !== temp) throw new Error(`${mark.metric} came ${mark.start}, not ${temp}`);
  return mark;
}

export const sinceLaunched = (mark) => ({ ...mark, ms: Number(mark.since_launched), from: mark.until - Number(mark.since_launched) });

export function sumOfWaits(waits) {
  const all = Object.values(waits);
  const sum = (field) => all.reduce((total, wait) => total + wait[field], 0);
  return {
    ms: sum('ms'),
    requests: sum('requests'),
    connections: sum('connections'),
    bytes: sum('bytes'),
    waits,
    spans: all.map(({ from, to }) => ({ from, to })),
  };
}

export function summaryOf(taken) {
  const middle = (field) => median(taken.map((run) => run[field]));
  const waits = Object.keys(taken[0].waits ?? {}).map((name) => {
    const each = taken.map((run) => run.waits[name]);
    const of = (field) => median(each.map((wait) => wait[field]));
    const ms = each.map((wait) => wait.ms);
    return [name, { median: Math.round(median(ms)), p90: Math.round(p90(ms)), requests: of('requests'), connections: of('connections') }];
  });
  return {
    runs: taken.map((run) => run.ms),
    requests: middle('requests'),
    connections: middle('connections'),
    bytes: Math.round(middle('bytes')),
    ...(waits.length ? { waits: Object.fromEntries(waits) } : {}),
  };
}

export function agedAnswer(json, min, now) {
  const answer = JSON.parse(json);
  const said = new Date(now - min * 60_000).toISOString();
  return JSON.stringify({ ...answer, asOf: said, card: { ...answer.card, staleAt: new Date(now - 60_000).toISOString() } });
}
