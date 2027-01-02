import type { Env, Leave, PlaceChip, Timing } from '../types.ts';
import type { MeDeps } from '../answer/answer.ts';
import {
  classOrigin,
  type Profile,
  classKey,
  chooseStopFor,
  classStartMs,
  classesOn,
  endOf,
  lateUntilMin,
  lateUntilMs,
  isResting,
  nextTripFor,
  restDetail,
  restSide,
  timingFor,
  lessonTimes,
  listOnlyOn,
  listOnlyRowKey,
  unplacedKey,
  unplacedOn,
} from './profile.ts';
import type { ListOnly, ListOnlyKind, TimetableClass, Unresolved } from './nusmods.ts';
import { TTL, WALK, sgt } from '../config.ts';
import { isoSeconds, named } from '../answer/format.ts';
import { clockAt } from '../clock.ts';
import { indexGraph } from '../answer/resolve.ts';
import {
  type Dest,
  arrivedText,
  boardingChoice,
  heldAt,
  isAtClass,
  isLateArrival,
  isStillThere,
  planTiming,
  reachedNow,
  stateAt,
  stopReached,
  tripAnswer,
} from '../answer/next.ts';
import { unlogged, withKeptArrivals } from '../answer/answer.ts';
import { GRAPH } from '../answer/graph.ts';
import { type DayRecord, type Plan, leaveOf, offStop, sgtDate } from '../answer/trip.ts';
import { type At, WAIT_EARLY_MS, lastSeenAt } from '../answer/phase.ts';
import { boardingChanged, changedByMoreThan, judgeTrip } from '../answer/judge.ts';
import { shortDigest } from '../http.ts';
import { edgeCache, inBackground } from '../timing.ts';
import { paceSpeed } from '../answer/walk.ts';
import { atHome } from '../answer/residences.ts';
import type { ChooseStop } from '../answer/card.ts';
import { m } from '../i18n.ts';

export type DayStatus = 'done' | 'next' | 'later';

interface DayEntry {
  key: string;
  label: string;
  title: string;
  line: string | null;
  status: DayStatus;
  startsAt: string;
  endsAt: string | null;
  venue?: string;
  removable: boolean;
}

export interface DayTrip extends DayEntry {
  kind: 'class';
  from: string | null;
  fromName: string | null;
  to: string;
  toName: string;
  leave?: Leave | null;
  onBus?: { svc: string; off: string | null; arrive: string | null; estimated: boolean } | null;
  arrived?: true;
  timing?: Timing | null;
}

export interface DayLesson extends DayEntry {
  kind: 'lesson';
  reason: 'stop' | ListOnlyKind;
  removable: false;
  choose: ChooseStop | null;
}

export type DayItem = DayTrip | DayLesson;

export interface DayPlan {
  date: string;
  dayStart: string;
  dayEnd: string;
  items: DayItem[];
  note: string | null;
}

type RevisedRoute = { bus: Plan } | { walk: Leave; walkAllS: number; bestBusS: number | null };

async function revisedRoute(ctx: ExecutionContext, nowMs: number, inputs: unknown[], here: At) {
  if (typeof caches === 'undefined' || here.lat === null || here.lon === null) return null;
  const cache = edgeCache();
  const scope = await shortDigest(JSON.stringify(inputs), 32);
  const x = Math.round(here.lon * 10_000);
  const y = Math.round(here.lat * 10_000);
  const cell = (dx: number, dy: number) => shortDigest(`${scope}/${x + dx}/${y + dy}`, 32);
  const origin = await cell(0, 0);
  const exact = new Request(`https://terminus.internal/route/${origin}`);
  const shared = new Request(`https://terminus.internal/route/${scope}`);
  const read = (request: Request) =>
    cache
      .match(request)
      .then((r) => r?.json<RevisedRoute & { origin: string }>())
      .catch(() => undefined);
  const copy = (await read(exact)) ?? (await read(shared));
  async function proximity(from: string): Promise<'nearby' | 'elsewhere'> {
    if (from === origin) return 'nearby';
    const offsets = [-1, 0, 1];
    const cells = offsets.flatMap((dx) => offsets.filter((dy) => dx || dy).map((dy) => cell(dx, dy)));
    return (await Promise.all(cells)).includes(from) ? 'nearby' : 'elsewhere';
  }
  return {
    copy,
    proximity: copy && 'bus' in copy ? await proximity(copy.origin) : undefined,
    keep(revised: RevisedRoute) {
      const leave = 'bus' in revised ? revised.bus.leave : revised.walk.at;
      if (!leave) return;
      const until = Date.parse(leave) - WAIT_EARLY_MS;
      const seconds = Math.min(TTL.staleMaxS, Math.floor((until - nowMs) / 1000));
      if (seconds <= 0) return;
      const body = JSON.stringify({ ...revised, origin });
      for (const key of [exact, shared]) {
        const response = new Response(body, { headers: { 'cache-control': `max-age=${seconds}` } });
        ctx.waitUntil(inBackground(() => cache.put(key, response)).catch(() => {}));
      }
    },
  };
}

export async function dayPlan(
  env: Env,
  ctx: ExecutionContext,
  nowMs: number,
  deps: MeDeps,
  profile: Profile,
  day: DayRecord | null,
  h12: boolean,
  here: At,
  userId: string,
): Promise<DayPlan> {
  const idx = indexGraph(GRAPH);
  const name = (code: string | null) => (code ? (idx.byCode.get(code)?.name ?? code) : null);
  const t = sgt(nowMs);
  const midnight = nowMs - (t.minutes * 60_000 + (nowMs % 60_000));
  const at = (min: number) => isoSeconds(midnight + min * 60_000);
  const state = stateAt(profile, day, here, nowMs);
  const homeStop = profile.home?.stops[0] ?? null;
  const homeHere = atHome(here.lat, here.lon, profile.home?.stops ?? []);
  const places: PlaceChip[] = [];
  const classes = classesOn(profile, nowMs);
  const quiet = unlogged(deps);
  const quietLater = withKeptArrivals(quiet, TTL.laterArrivalsMs);

  const coming = nextTripFor(profile, nowMs, state);
  const reached = reachedNow(profile, nowMs, state, coming) ?? (homeHere && coming?.trip.home ? coming.trip : null);
  const reachedKey = reached && classKey(reached);
  const resting = isResting(profile, nowMs);

  const trips: DayTrip[] = [];
  let prev: TimetableClass | undefined;
  const pending: Array<Promise<void>> = [];
  let nextTaken = false;

  for (const c of classes) {
    const key = classKey(c);
    if (state.skipped.has(key)) continue;
    const done = (state.done.has(key) && !state.held.has(key) && c.arriveByMin <= t.minutes) || lateUntilMin(c) <= t.minutes;
    const status: DayStatus = done ? 'done' : nextTaken ? 'later' : 'next';
    if (status === 'next') nextTaken = true;
    const fromHome = status === 'next' && homeHere;
    const { from, fromVenue, fromWalkS, walkAllS, walkTo } = fromHome
      ? { from: homeStop, fromVenue: null, fromWalkS: undefined }
      : classOrigin(profile, prev, state, c);
    const item: DayTrip = {
      kind: 'class',
      key,
      label: c.label,
      title: c.label,
      line: null,
      status,
      from,
      fromName: name(from),
      to: c.to,
      toName: name(c.to) ?? c.to,
      startsAt: at(c.arriveByMin),
      endsAt: at(endOf(c)),
      venue: c.venue || undefined,
      removable: !done && (!state.done.has(key) || day?.trips[key]?.provisional === true),
    };
    const dest: Dest = { to: c.to, label: c.label, why: 'class', from, trip: c, fromVenue, fromWalkS, walkAllS, walkTo };
    const plan = status === 'next' ? state.plans?.[key] : undefined;
    const step = day?.steps?.[key] ? { trip: key, target: day.steps[key] } : undefined;
    const failed = (e: unknown) => console.error('day leave-by failed', e instanceof Error ? e.name : typeof e);
    const isThere = () => {
      if (resting) return;
      const seen = state.done.has(key) ? day?.trips[key] : undefined;
      const isLate = seen ? isLateArrival(c, seen) : c.arriveByMin <= t.minutes;
      item.arrived = true;
      item.line = arrivedText(c, isLate ? stopReached(profile, c, heldAt(c, here), nowMs)?.name : undefined);
    };
    if (status === 'next' && !state.done.has(key) && !(fromHome && c.home)) pending.push(nextRow().catch(failed));
    else if (status === 'later' && from) pending.push(laterRow().catch(failed));
    if (key === reachedKey || isStillThere(profile, day, state, c, nowMs)) isThere();
    trips.push(item);
    prev = c;

    async function nextRow(): Promise<void> {
      if (isAtClass(profile, c, here, nowMs)) return isThere();
      const speedMs = paceSpeed(profile.walkPace);
      const choice = (bus: Plan) => boardingChoice(nowMs, profile, dest, here, bus, step);
      const early = plan?.leave && Date.parse(plan.leave) - nowMs > WAIT_EARLY_MS;
      const current = early && plan.located && here.lat !== null ? choice(plan) : undefined;
      const revised =
        current !== undefined && plan && boardingChanged(plan, current)
          ? await revisedRoute(ctx, nowMs, [userId, profile, day, key, current.candidates], here)
          : null;
      const copy = revised?.copy;
      if (
        copy &&
        'walk' in copy &&
        current?.walkAllS != null &&
        !changedByMoreThan(copy.walkAllS, current.walkAllS, WALK.boardBufferS / 2) &&
        !changedByMoreThan(copy.bestBusS, current.bestBusS, WALK.boardBufferS)
      ) {
        item.leave = copy.walk;
        item.timing = timingFor(isoSeconds(nowMs + current.walkAllS * 1000), c, 0, nowMs, h12);
        return;
      }
      const j = await judgeTrip(
        {
          at: here,
          stored: copy && 'bus' in copy ? copy.bus : plan,
          revised: revised?.proximity,
          to: c.to,
          classAtMs: classStartMs(c, nowMs),
          lateUntilMs: lateUntilMs(c, nowMs),
          speedMs,
          boardingChoice: (bus) => (bus === plan && current !== undefined ? current : choice(bus)),
          search: (setOff) => tripAnswer(env, ctx, nowMs, quiet, profile, dest, setOff, places, h12, step),
        },
        nowMs,
      );
      if (j.remember?.located && !j.remember.seen) revised?.keep({ bus: j.remember });
      if (j.is === 'there') {
        return;
      } else if (j.is === 'aboard') {
        const { b } = j.on;
        if (j.on.phase === 'riding') item.onBus = { svc: b.svc, off: offStop(b), arrive: b.arrive, estimated: true };
        else {
          const second = b.change!;
          item.line = m().svcAtStop(second.svc, second.board ? m().approx(clockAt(Date.parse(second.board), h12)) : null, second.stop);
        }
      } else if (j.is === 'planned' && j.kept && j.bus) {
        item.leave = leaveOf(j.bus);
        if (j.bus.missed) item.timing = planTiming(dest, j.bus, nowMs, h12, profile);
      } else if (from || walkAllS !== undefined || lastSeenAt(here, plan).lat !== null) {
        const a = await j.fresh();
        if (a.foot && a.leave && !a.leave.svc && current?.walkAllS != null)
          revised?.keep({ walk: a.leave, walkAllS: current.walkAllS, bestBusS: current.bestBusS });
        item.leave = a.leave ?? null;
        item.timing = a.timing ?? null;
      }
    }

    async function laterRow(): Promise<void> {
      const a = await tripAnswer(env, ctx, nowMs, quietLater, profile, dest, { lat: null, lon: null }, places, h12, step);
      item.leave = a.leave ?? null;
      const l = item.leave;
      item.timing = a.timing ? timingFor(l?.arrive, c, 0, nowMs, h12, l?.estimated || l?.stale) : null;
    }
  }
  await Promise.all(pending);
  for (const it of trips) it.line ??= dayLine(it, h12);

  const lessons = state.away ? [] : unplacedOn(profile, nowMs);
  const listOnly = listOnlyOn(profile, nowMs);
  const items = [...trips, ...lessons.map(unplacedRow), ...listOnly.map(listOnlyRow)].sort((a, b) => a.startsAt.localeCompare(b.startsAt));

  const r = restSide(profile, nowMs);
  const startMin = r?.startMin ?? Math.max(0, Math.min(profile.dayStartMin, ...classes.map((x) => x.arriveByMin - 90)));
  const endMin = Math.max(
    profile.dayEndMin,
    ...classes.map((x) => endOf(x) + 45),
    ...[...lessons, ...listOnly].map((u) => lessonTimes(u).endMin),
  );

  return {
    date: sgtDate(nowMs),
    dayStart: at(startMin),
    dayEnd: at(Math.min(endMin, 1440)),
    items,
    note: items.length || classes.length ? null : restDetail(profile, nowMs, h12),
  };

  function unplacedRow(u: Unresolved): DayLesson {
    const done = isOver(u);
    return lessonRow(u, {
      reason: 'stop',
      key: unplacedKey(u),
      line: done ? null : m().needsStop,
      venue: u.venue,
      choose: done ? null : chooseStopFor(u),
    });
  }

  function listOnlyRow(u: ListOnly): DayLesson {
    return lessonRow(u, { reason: u.kind, key: listOnlyRowKey(u), line: m()[u.kind], choose: null });
  }

  function isOver(u: Unresolved | ListOnly): boolean {
    return lessonTimes(u).endMin <= t.minutes;
  }

  function lessonRow(
    u: Unresolved | ListOnly,
    { reason, key, line, venue, choose }: Pick<DayLesson, 'reason' | 'key' | 'line' | 'venue' | 'choose'>,
  ): DayLesson {
    const { startMin, endMin } = lessonTimes(u);
    return {
      kind: 'lesson',
      reason,
      key,
      label: u.module,
      title: u.module,
      line,
      status: isOver(u) ? 'done' : 'later',
      startsAt: at(startMin),
      endsAt: at(endMin),
      venue,
      removable: false,
      choose,
    };
  }
}

export function dayLine(it: DayTrip, h12: boolean): string | null {
  if (it.status === 'done') return null;
  const at = (iso: string) => clockAt(Date.parse(iso), h12);
  if (it.onBus) {
    const b = it.onBus;
    return [
      m().onThe(b.svc),
      b.off ? m().offAt(b.off) : null,
      b.arrive ? m().arriveAt(b.estimated ? m().approx(at(b.arrive)) : at(b.arrive)) : null,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  const l = it.leave;
  if (!l?.at) return null;
  const by = m().leaveBy(l.estimated || l.stale ? m().approx(at(l.at)) : at(l.at));
  const how = l.svc ? m().svcFrom(named({ svc: l.svc, paid: l.paid }), l.stop ?? it.fromName ?? '') : m().walk;
  return [by, how, it.timing?.status === 'late' ? it.timing.text : null].filter(Boolean).join(' · ');
}
