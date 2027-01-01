import type { Answer, Arrival, Env, FeedState, Graph, ResolveInput, ScoredOption, Stop, StopArrivals } from '../types.ts';
import { STEP, WALK } from '../config.ts';
import { arrivalsPaused, getArrivals } from '../feeds/fms.ts';
import { getPublicArrivals, publicArrivalsPaused } from '../feeds/lta.ts';
import { isPublic, publicCodeOf, shuttleCalls, svcName } from './public.ts';
import { blankAnswer, buildAnswer, isoSeconds, shortStop } from './format.ts';
import {
  candidateStops,
  closedJustNow,
  confidence,
  endWalkFromS,
  indexGraph,
  nearestStop,
  pickAlt,
  scoreOptions,
  wholeWalk,
} from './resolve.ts';
import { logAnswer } from '../ops/analytics.ts';
import { type LeaveInput, departureOf, departures, leaveBy, boardingNow, splitWindow } from './leave.ts';
import { latestArrival, stepFrom } from './step.ts';
import { planTransfers } from './transfer.ts';
import { GRAPH, GRAPH_PUBLIC } from './graph.ts';
import { m } from '../i18n.ts';
import { haversineM } from '../geo.ts';

export interface MeDeps {
  answerFor: (env: Env, ctx: ExecutionContext, input: ResolveInput, label: string | null, nowMs: number) => Promise<Answer>;
  collectArrivals: (
    env: Env,
    ctx: ExecutionContext,
    codes: string[],
    nowMs: number,
    graph?: Graph,
    freshMs?: number,
    isBoard?: boolean,
  ) => Promise<Map<string, StopArrivals>>;
}

const unreached = (code: string, nowMs: number): StopArrivals => ({ code, arrivals: [], fetchedAt: nowMs, stale: false, available: false });

const asFailing = (sa: StopArrivals | null, isFailing: boolean): StopArrivals | null => (sa && isFailing ? { ...sa, failing: true } : sa);

export async function collectArrivals(
  env: Env,
  ctx: ExecutionContext,
  codes: string[],
  nowMs: number,
  graph: Graph = GRAPH,
  freshMs?: number,
  isBoard = false,
): Promise<Map<string, StopArrivals>> {
  const idx = indexGraph(graph);
  const closing = isBoard ? codes.flatMap((code) => idx.servingStop.get(code) ?? []).filter((svc) => closedJustNow(graph, svc, nowMs)) : [];
  const tripped = { shuttle: false, public: false };
  const [read, isShuttlePaused, isPublicPaused] = await Promise.all([
    Promise.all(
      codes.map(async (code) => {
        const stop = idx.byCode.get(code);
        const pub = stop && publicCodeOf(stop);
        return Promise.all([
          stop && shuttleCalls(stop)
            ? getArrivals(env, ctx, code, nowMs, freshMs, () => (tripped.shuttle = true)).catch(() => null)
            : undefined,
          pub ? getPublicArrivals(env, ctx, graph, code, pub, nowMs, freshMs, () => (tripped.public = true)).catch(() => null) : undefined,
        ]);
      }),
    ),
    closing.some((svc) => !isPublic(graph, svc)) && arrivalsPaused(env),
    closing.some((svc) => isPublic(graph, svc)) && publicArrivalsPaused(env),
  ]);
  const settled = read.map(([shuttle, pub], i) => {
    const s = shuttle && asFailing(shuttle, isShuttlePaused || tripped.shuttle);
    const p = pub && asFailing(pub, isPublicPaused || tripped.public);
    if (s === undefined) return p ?? unreached(codes[i], nowMs);
    if (p === undefined) return s ?? unreached(codes[i], nowMs);
    return mergeFeeds(codes[i], nowMs, s, p);
  });
  return new Map(codes.map((code, i) => [code, settled[i]]));
}

export function mergeFeeds(code: string, nowMs: number, shuttle: StopArrivals | null, pub: StopArrivals | null): StopArrivals {
  const state = (sa: StopArrivals | null): FeedState =>
    sa
      ? { fetchedAt: sa.fetchedAt, stale: sa.stale, available: sa.available, ...(sa.failing && { failing: sa.failing }) }
      : { fetchedAt: nowMs, stale: false, available: false };
  const up = [shuttle, pub].filter((sa): sa is StopArrivals => sa !== null && sa.available);
  return {
    code,
    arrivals: [...(shuttle?.arrivals ?? []), ...(pub?.arrivals ?? [])],
    fetchedAt: up.length ? Math.min(...up.map((sa) => sa.fetchedAt)) : nowMs,
    stale: up.some((sa) => sa.stale),
    available: up.length > 0,
    feeds: { shuttle: state(shuttle), public: state(pub) },
    ...(shuttle?.unread ? { unread: shuttle.unread } : {}),
  };
}

export function destinationStop(
  stops: Map<string, Stop>,
  codes: (string | null)[],
  lat: number | null,
  lon: number | null,
  originCode: string | null = null,
): Stop | undefined {
  const destSides = codes
    .map((c) => (c ? stops.get(c) : undefined))
    .filter((s): s is Stop => Boolean(s))
    .flatMap((s) => {
      const opp = s.opposite ? stops.get(s.opposite) : undefined;
      return opp ? [s, opp] : [s];
    });
  const walkS = (d: Stop) => (lat != null ? haversineM(lat, lon!, d.lat, d.lon) / WALK.speedMs : originCode === d.code ? 0 : Infinity);
  return destSides.filter((d) => walkS(d) < 45).sort((a, b) => walkS(a) - walkS(b))[0];
}

export async function answerFor(
  env: Env,
  ctx: ExecutionContext,
  input: ResolveInput,
  destLabel: string | null,
  nowMs: number,
  collect: typeof collectArrivals = collectArrivals,
): Promise<Answer> {
  const graph = input.publicBuses ? GRAPH_PUBLIC : GRAPH;
  const idx = indexGraph(graph);
  const cands = candidateStops(graph, input, { nowMs });
  const originStop = input.originCode ? (idx.byCode.get(input.originCode) ?? null) : null;
  const fallbackStop = cands[0]?.stop ?? originStop;

  const dest = input.to ? idx.byCode.get(input.to) : undefined;
  const atDest = destinationStop(
    idx.byCode,
    [input.to, ...(input.destAt ? [] : (input.toAlso ?? []))],
    input.lat,
    input.lon,
    input.originCode,
  );
  const atVenue =
    input.lat != null && input.destAt != null && haversineM(input.lat, input.lon!, input.destAt.lat, input.destAt.lon) <= WALK.atVenueM;
  if (dest && (atDest || atVenue)) return arrivedAnswer(atDest ?? dest, destLabel, nowMs);
  if (!cands.length) return blankAnswer(nowMs, m().noStartPoint, m().noStartPointHint);

  const transfers = planTransfers(graph, input, cands);
  const byStop = await collect(env, ctx, [...cands.map((c) => c.stop.code), ...transfers.fetch], nowMs, graph, input.arrivalsFreshMs);

  const endWalk = (o: ScoredOption) => endWalkFromS(input, o.to?.code);
  const walkWeight = input.walkWeight ?? WALK.sunWeight;
  const options = scoreOptions(graph, cands, byStop, nowMs, endWalk, {
    walkWeight,
    ...(input.arriveBy ? { openBy: input.arriveBy.atMs } : {}),
    ...(transfers.routes.length ? { transfers: transfers.routes } : {}),
  });
  const alt = pickAlt(options);
  const chosen = options[0]?.stop.code ?? fallbackStop?.code ?? '';
  const arrivals: Arrival[] = (byStop.get(chosen)?.arrivals ?? []).map((a) =>
    a.svc === svcName(a.svc) ? a : { ...a, svc: svcName(a.svc) },
  );

  const walk = wholeWalk(graph, input, originStop ?? fallbackStop);
  const walkAllS = walk?.s ?? null;
  const walkEndS = walk?.endS ?? endWalkFromS(input);
  const built = buildAnswer({
    options,
    noRoute: !transfers.routes.length && cands.every((c) => !c.legs.length),
    alt,
    fallbackStop,
    nearestStop: nearestStop(graph, input.lat, input.lon),
    origin: input.lat == null ? originStop : null,
    destLabel,
    walkAllS,
    endWalk,
    walkEndS,
    walkWeight,
    confidence: confidence(options, input.lat != null, endWalk, walkWeight),
    arrivals,
    nowMs,
  });
  const answer: Answer = built;
  if (answer.foot && walk) answer.footTo = walk.to;
  const walking = answer.departsAt == null && answer.arriveAt != null;
  const leaveInput: LeaveInput = {
    options,
    candidates: cands,
    byStop,
    graph,
    arriveBy: input.arriveBy,
    walkAllS: walking ? walkAllS : null,
    walkEndS,
    endWalk,
    walkWeight,
    nowMs,
  };
  answer.leave = leaveBy(leaveInput);
  const boarding = answer.leave ? null : boardingNow(leaveInput);
  if (boarding) answer.boarding = boarding;
  if (input.step) Object.assign(answer, withSteps(answer, leaveInput, input.step, walking, nowMs));
  Object.assign(answer, splitWindow(answer.leave));

  if (input.log !== false) logAnswer(env, answer.quality);

  return answer;
}

export function withSteps(
  answer: Answer,
  f: LeaveInput,
  step: NonNullable<ResolveInput['step']>,
  walking: boolean,
  nowMs: number,
): Pick<Answer, 'steps' | 'choices' | 'leave'> {
  const firstMs = answer.departsAt ? Date.parse(answer.departsAt) : nowMs;
  const lastArriveMs = f.arriveBy ? latestArrival(f.arriveBy.atMs) : null;
  const until = lastArriveMs ?? Math.max(firstMs, nowMs) + STEP.laterMaxS * 1000 + STEP_WALK_MS;
  const all = departures(f, until, step.target);
  const best = f.options[0];
  const headline = !walking && best && answer.departsAt ? departureOf(all, best) : null;
  const leave = answer.leave && !f.arriveBy && headline ? { ...answer.leave, bus: headline.bus } : answer.leave;
  const own = leave ? (leave.svc ? leave : null) : headline;
  const result = stepFrom({ ...step, own, all, lastArriveMs, nowMs });
  if (!result.steps) return result;
  const { steps, choices, selected } = result;
  const options = { steps, choices: { ...choices, headline: headline?.bus ?? null } };
  if (!selected) return options;
  const { bus: _bus, ...picked } = selected;
  if (f.arriveBy && picked.endWalkS && picked.arrive) {
    picked.arrive = isoSeconds(Date.parse(picked.arrive) + picked.endWalkS * 1000);
    delete picked.endWalkS;
  }
  return { ...options, leave: picked };
}

const STEP_WALK_MS = 30 * 60_000;

type Answers = Pick<MeDeps, 'answerFor'>;

const asking = <D extends Answers>(deps: D, more: Partial<ResolveInput>): D => ({
  ...deps,
  answerFor: (env, ctx, input, label, nowMs) => deps.answerFor(env, ctx, { ...input, ...more }, label, nowMs),
});

export const unlogged = <D extends Answers>(deps: D): D => asking(deps, { log: false });

export const withKeptArrivals = <D extends Answers>(deps: D, freshMs: number): D => asking(deps, { arrivalsFreshMs: freshMs });

export function arrivedAnswer(stop: Stop, destLabel: string | null, nowMs: number): Answer {
  return {
    label: m().youreHere,
    detail:
      destLabel && !destLabel.includes(' @ ') && destLabel !== stop.name && destLabel !== shortStop(stop.name, 14)
        ? m().destIsAt(destLabel, stop.name)
        : m().youreAt(stop.name),
    alt: null,
    stop: { code: stop.code, name: stop.name, confidence: 1 },
    quality: 'live',
    asOf: new Date(nowMs).toISOString(),
    arrivals: [],
    arrived: true,
    leave: null,
  };
}
