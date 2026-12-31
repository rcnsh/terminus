import { loadCalendar } from '../timetable/calendarsync.ts';
import type { Env } from '../types.ts';
import {
  type Phase,
  type Plan,
  type DayRecord,
  type EndedOn,
  type TripUpdate,
  endOfDayMs,
  missOnly,
  originOnly,
  retimeBoarding,
  sgtDate,
  tripRev,
} from '../answer/trip.ts';
import type { MeDeps } from '../answer/answer.ts';
import { answerWake, loadWake, nudgeOf } from '../answer/rider.ts';
import { type Delivered, nudgeUser, pushEnabled, retryLiveStart, updateLive } from './push.ts';
import { type LiveActivityState, apnsEnabled, liveActivityState } from './apns.ts';
import { type Lang, withLang } from '../i18n.ts';
import { scopeCache } from '../feeds/edgecache.ts';
import { STEP } from '../config.ts';
import { answerFor, collectArrivals } from '../answer/answer.ts';
import { withTimedBindings } from '../timing.ts';
import { shortDigest } from '../http.ts';
import { within } from '../within.ts';
import { type Rowed, type RowedAsk, endDayRow, readsDayRows, writeDayRow } from '../answer/triprow.ts';

export const MAX_DAY_TRIPS = 32;
export const MAX_DAY_PLANS = 40;
export const MAX_DAY_REVS = 64;
export const MAX_ENDED_SESSIONS = 16;

const LIVE_PHASES: ReadonlySet<string> = new Set<Phase>(['due', 'heading', 'waiting', 'riding', 'missed']);
const MIN_WAKE_GAP_MS = 30_000;
const MAX_RETRY_GAP_MS = 8 * 60_000;
const ROW_TIMEOUT_MS = 1_000;
const ROW_RETRY_MS = [1_000, 4_000, 15_000];
const ROW_WAKE_MS = 5 * 60_000;

interface Pushed {
  key: string | null;
  phase: string;
  at?: number;
  gone?: boolean;
  live?: string;
  started?: Started;
}

interface Unsure {
  said: string | null;
  fails: number;
}

interface Started {
  key: string;
  sessions: string[];
  tokens?: string[];
  retry?: boolean;
}

function withStarts(s: Started, out: Delivered): Started {
  const { retry: _tried, ...rest } = s;
  return { ...rest, sessions: [...new Set([...s.sessions, ...(out.started ?? [])])], ...(out.startFailed ? { retry: true } : {}) };
}

type Ended = Record<string, string[]>;

interface LastWake {
  at: number;
}

interface Woke {
  next: number | null;
  retry?: boolean;
  seen?: LastWake;
}

interface Row {
  rev: number;
  owed: boolean;
}

const owedAfter = (last?: Row): Row => ({ rev: Math.max((last?.rev ?? 0) + 1, Date.now()), owed: true });

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

const rowLate = () => new Error('trip row timed out');

export class Trip {
  private rowQueue: Promise<unknown> = Promise.resolve();
  private rowRetrying = false;
  private readonly state: DurableObjectState;
  private readonly storage: DurableObjectStorage;
  private readonly env: Env | null;

  constructor(state: DurableObjectState, env: unknown) {
    this.state = state;
    this.storage = state.storage;
    this.env = env && typeof env === 'object' && 'DB' in env ? withTimedBindings(env as Env) : null;
    if (this.env) scopeCache(this.env);
  }

  async fetch(req: Request): Promise<Response> {
    if (req.method !== 'POST') return this.handle(req);
    if (new URL(req.url).pathname === '/rowed') {
      const { again } = (await req.json().catch(() => ({}))) as RowedAsk;
      return Response.json(await this.rowed(again === true));
    }
    const res = await this.state.blockConcurrencyWhile(() => this.handle(req));
    this.state.waitUntil(this.keepRow());
    return res;
  }

  private async handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === 'POST' && url.pathname === '/clear') {
      await this.storage.deleteAll();
      const deleteAt = endOfDayMs(Date.now());
      await this.storage.put('gone', true);
      await this.storage.put('deleteAt', deleteAt);
      await this.storage.setAlarm(deleteAt);
      return Response.json({ ok: true });
    }
    if (await this.storage.get<boolean>('gone')) {
      if (req.method === 'GET') return Response.json(null);
      const { date } = (await req.json().catch(() => ({}))) as { date?: string };
      return Response.json(today(null, date ?? ''));
    }

    if (req.method === 'GET' && url.pathname === '/day') {
      const day = await this.storedDay();
      const date = url.searchParams.get('date') ?? '';
      return Response.json(day && day.date === date ? day : null);
    }

    if (req.method === 'POST' && url.pathname === '/update') {
      return Response.json(await this.update((await req.json()) as TripUpdate));
    }

    if (req.method === 'POST' && url.pathname === '/ended') {
      await this.noteEnded((await req.json()) as EndedOn);
      return Response.json({ ok: true });
    }

    return new Response('not found', { status: 404 });
  }

  private async update(u: TripUpdate): Promise<DayRecord> {
    const stored = await this.storedDay();
    const next = today(stored, u.date);
    let changed = next !== stored;
    if (u.user && (await this.storage.get<string>('userId')) !== u.user) await this.storage.put('userId', u.user);
    const fresh = (key: string) => typeof u.basis?.[key] === 'number' && tripRev(next, key) === u.basis[key];
    const plansIn = Object.entries(u.plans ?? {}).filter(([key]) => fresh(key));
    for (const { key, rec } of u.items ?? []) {
      if (u.basis?.[key] !== undefined && !fresh(key)) {
        const plan = next.plans?.[key];
        if (rec?.kind !== 'arrived' || next.trips[key] || !plan || plan.located) continue;
        delete next.plans![key];
      }
      if (rec && !(key in next.trips) && Object.keys(next.trips).length >= MAX_DAY_TRIPS) continue;
      if (rec) next.trips[key] = rec;
      else delete next.trips[key];
      bump(next, key);
      changed = true;
    }
    if (plansIn.length) {
      const plans = { ...next.plans };
      for (const [key, plan] of plansIn) {
        if (plan) plans[key] = plan;
        else delete plans[key];
        bump(next, key);
      }
      next.plans = newest(plans, MAX_DAY_PLANS);
      changed = true;
    }
    for (const [key, step] of Object.entries(u.steps ?? {})) {
      const steps = { ...next.steps };
      const chosen = Object.keys(steps);
      if (step && !(key in steps) && chosen.length >= STEP.maxTrips) {
        const expired = chosen.find((trip) => Date.parse(steps[trip].board) <= Date.now());
        if (!expired) continue;
        delete steps[expired];
        bump(next, expired);
      }
      if (step) steps[key] = step;
      else delete steps[key];
      next.steps = steps;
      if (next.plans?.[key]) {
        const { [key]: old, ...plans } = next.plans;
        next.plans = old.missed ? { ...plans, [key]: missOnly(old.missed) } : plans;
        if (u.keepOrigin === key && old.located && old.stopCode && !old.missed) next.plans[key] = originOnly(old);
      }
      bump(next, key);
      changed = true;
    }
    if (u.retime && next.plans) {
      for (const [key, plan] of Object.entries(next.plans)) {
        const revised = retimeBoarding(plan, u.retime, u.retime.at);
        if (revised === plan) continue;
        next.plans[key] = revised;
        bump(next, key);
        changed = true;
      }
    }
    const refused = plansIn.length < Object.keys(u.plans ?? {}).length;
    if (u.watch && !refused) {
      if ((await this.storage.get<string>('userId')) !== u.watch.userId) await this.storage.put('userId', u.watch.userId);
      const pending = await this.storage.get<number>('wakeAt');
      const last = await this.storage.get<LastWake>('lastWake');
      const asked = last ? Math.max(u.watch.at, last.at + MIN_WAKE_GAP_MS) : u.watch.at;
      const at = pending !== undefined ? Math.min(pending, asked) : asked;
      if (at !== pending) await this.storage.put('wakeAt', at);
      if (next.watch !== at) {
        next.watch = at;
        changed = true;
      }
    }
    if (u.pushed) {
      const last = await this.storage.get<Pushed>('pushed');
      if (!(last?.at !== undefined && last.at > u.pushed.at)) {
        const now: Pushed = { ...last, key: u.pushed.key, phase: u.pushed.phase, at: u.pushed.at };
        if (u.pushed.gone) now.gone = true;
        else delete now.gone;
        await this.storage.put('pushed', now);
      }
    }
    if (changed) await this.putDay(next);
    await this.arm(u.deleteAt);
    return next;
  }

  private async noteEnded({ session, trips, deleteAt }: EndedOn): Promise<void> {
    const { [session]: was = [], ...others } = (await this.storage.get<Ended>('ended')) ?? {};
    if (JSON.stringify(was) === JSON.stringify(trips)) return;
    await this.storage.put('ended', trips.length ? newest({ ...others, [session]: trips }, MAX_ENDED_SESSIONS) : others);
    await this.arm(deleteAt);
  }

  private async shownOrEnded(trip: string | null, started?: Started): Promise<ReadonlySet<string>> {
    const ended = Object.entries((await this.storage.get<Ended>('ended')) ?? {});
    return new Set([...(started?.sessions ?? []), ...ended.filter(([, trips]) => trip !== null && trips.includes(trip)).map(([s]) => s)]);
  }

  async alarm(): Promise<void> {
    const nowMs = Date.now();
    await loadCalendar(this.env, nowMs);
    const deleteAt = await this.storage.get<number>('deleteAt');
    if (deleteAt === undefined || nowMs >= deleteAt - 1000) {
      const userId = await this.storage.get<string>('userId');
      const day = await this.storedDay();
      await this.storage.deleteAlarm();
      await this.storage.deleteAll();
      if (userId && day) {
        this.rowQueue = this.rowQueue.then(() => this.endRow(userId, day.date));
        await this.rowQueue;
      }
      return;
    }
    const rowAt = await this.storage.get<number>('rowAt');
    if (rowAt !== undefined && nowMs >= rowAt - 1000) await this.storage.delete('rowAt');
    const owed = await this.storage.get<number>('waking');
    const asked = await this.storage.get<number>('wakeAt');
    const wakeAt = owed === undefined ? asked : asked === undefined ? owed : Math.min(owed, asked);
    let woke: Woke | null = null;
    if (wakeAt !== undefined && nowMs >= wakeAt - 1000) {
      await this.storage.put('waking', wakeAt);
      await this.storage.delete('wakeAt');
      const fails = (await this.storage.get<number>('wakeFails')) ?? 0;
      try {
        woke = await this.wake(nowMs);
        if (fails) await this.storage.delete('wakeFails');
      } catch (err) {
        console.error('trip wake failed', err instanceof Error ? err.message : typeof err);
        await this.storage.put('wakeFails', fails + 1);
        woke = { next: nowMs + Math.min(MIN_WAKE_GAP_MS * 2 ** fails, MAX_RETRY_GAP_MS), retry: true };
      }
    }
    await this.state.blockConcurrencyWhile(async () => {
      if (await this.cleared()) return;
      if (woke) {
        const asked = await this.storage.get<number>('wakeAt');
        const next = woke.next === null ? asked : asked === undefined ? woke.next : Math.min(asked, woke.next);
        if (next === undefined) await this.storage.delete('wakeAt');
        else await this.storage.put('wakeAt', next);
        await this.storage.delete('waking');
        if (woke.seen) await this.storage.put('lastWake', woke.seen);
        if (woke.next !== null && !woke.retry && next !== undefined) {
          const d = today(await this.storedDay(), sgtDate(nowMs));
          await this.putDay({ ...d, watch: next });
        } else if (next === undefined) {
          const d = await this.storedDay();
          if (d?.watch !== undefined) {
            const { watch: _gone, ...rest } = d;
            await this.putDay(rest);
          }
        }
      }
      await this.arm();
    });
    this.state.waitUntil(this.keepRow());
  }

  private async wake(nowMs: number): Promise<Woke> {
    const stop: Woke = { next: null };
    const env = this.env;
    const userId = await this.storage.get<string>('userId');
    if (!env?.DB || !userId || !pushEnabled(env)) return stop;
    const rows = await loadWake(env, userId);
    const { audience } = rows;
    if (audience.devices === 0) return stop;
    const stored = await this.storedDay();
    const date = sgtDate(nowMs);
    const day = stored && stored.date === date ? stored : null;
    const ctx = { waitUntil: (p: Promise<unknown>) => this.state.waitUntil(p), passThroughOnException() {} } as unknown as ExecutionContext;
    const plans: Promise<unknown>[] = [];
    const revs = new Map<string, number>();
    const expected = (key: string) => revs.get(key) ?? tripRev(day, key);
    const savePlan = (key: string, plan: Plan) => {
      const p = this.state.blockConcurrencyWhile(async () => {
        if (await this.cleared()) return;
        revs.set(key, (await this.putPlan(date, key, plan, expected(key))) ?? expected(key));
      });
      plans.push(p);
      return p;
    };
    const deps: MeDeps = { answerFor, collectArrivals };
    const lang: Lang = audience.iphoneLang ?? 'en';
    const card = await withLang(lang, () => answerWake(env, ctx, deps, rows, day, nowMs, { savePlan, h12: audience.iphoneH12 }));
    await Promise.allSettled(plans);
    if (plans.length && readsDayRows(env)) await this.writeRow();
    const keys = new Set([...revs.keys(), ...(card?.key ? [card.key] : [])]);
    let stale = false;
    if (keys.size && !(await this.cleared())) {
      const stored = today(await this.storedDay(), date);
      stale = [...keys].some((k) => tripRev(stored, k) !== expected(k));
    }
    const seen: LastWake = { at: nowMs };
    const soon: Woke = { next: nowMs + MIN_WAKE_GAP_MS, seen };
    if (stale) return soon;
    const tripKey = card?.key ?? null;
    const chosen = choicesOf(day, tripKey);
    let crossed = false;
    const note = (now: Pushed, sent: 'nudge' | 'live' | 'nothing') =>
      this.state.blockConcurrencyWhile(async () => {
        if (await this.cleared()) return;
        const newer = await this.storage.get<Pushed>('pushed');
        const isOlder = newer?.at !== undefined && newer.at > nowMs;
        const choices = choicesOf(today(await this.storedDay(), date), tripKey);
        if (isOlder || choices.trips !== chosen.trips || choices.step !== chosen.step) crossed = true;
        if (sent !== 'nothing') {
          await this.storage.put('pushed', isOlder ? { ...newer, live: now.live, started: now.started } : now);
        }
        if (sent === 'live') return;
        if (crossed) {
          const isSame = sent === 'nudge' && choices.step === chosen.step;
          await this.storage.put('unsure', { said: isSame ? saidBy(now) : null, fails: 0 } satisfies Unsure);
        } else if (sent === 'nudge') await this.storage.delete('unsure');
      });
    const last = (await this.storage.get<Pushed>('pushed')) ?? null;
    const apns = apnsEnabled(env) && audience.lives > 0;
    if (!card) {
      if (apns && last?.live) {
        const out = await updateLive(env, userId, { state: JSON.parse(last.live) as LiveActivityState }, 'end', nowMs);
        if (out.sent > 0 || out.failed === 0) {
          await note({ ...last, live: undefined }, 'live');
        } else {
          throw new Error('live activity end not sent');
        }
      }
      return crossed ? soon : stop;
    }

    const live = liveActivityState(card.answer);
    const shown = typeof last?.started === 'object' && last.started.key === card.key ? last.started : null;
    const { phase } = card.answer.card;
    const running = await Promise.all(audience.live.map(async (on) => ({ ...on, tag: await shortDigest(on.token) })));
    const noted = new Set(last?.started?.tokens);
    const showing = running.filter(({ tag }) => LIVE_PHASES.has(phase) || (phase === 'arrived' && !noted.has(tag)));
    const started: Started | undefined = card.key
      ? {
          key: card.key,
          sessions: [...new Set([...(shown?.sessions ?? []), ...showing.map((on) => on.session)])],
          tokens: [...new Set([...(shown?.tokens ?? []), ...running.map((on) => on.tag)])],
          ...(shown && !shown.retry ? {} : { retry: true }),
        }
      : last?.started;
    const now: Pushed = {
      key: card.key,
      phase,
      at: nowMs,
      ...(card.answer.card.gone ? { gone: true } : {}),
      live: JSON.stringify(live),
      ...(started ? { started } : {}),
    };
    const unsure = await this.storage.get<Unsure>('unsure');
    const isUnsure = unsure !== undefined && unsure.said !== saidBy(now);
    if (unsure && !isUnsure) await this.storage.delete('unsure');
    const changed =
      isUnsure ||
      (last ? last.key !== now.key || last.phase !== now.phase || Boolean(last.gone) !== Boolean(now.gone) : now.phase !== 'idle');
    const { answerIn, clockChosen } = card;
    let unsent = false;
    const urgent = now.phase === 'due' || now.phase === 'missed';
    const isBackOut = last?.phase === 'arrived' && last.key === now.key;
    const startLive = LIVE_PHASES.has(now.phase) && !isBackOut && apnsEnabled(env) && card.key !== null;
    if (!changed && last && now.started?.retry && startLive) {
      const out = await retryLiveStart(
        env,
        userId,
        { answer: card.answer, urgent, lang, answerIn, clockChosen, startedFor: await this.shownOrEnded(live.trip, now.started) },
        nowMs,
      );
      now.started = withStarts(now.started, out);
      await note({ ...last, started: now.started }, out.started?.length || out.startFailed ? 'nudge' : 'live');
    }
    if (changed) {
      const isNextTrip = now.phase === 'idle' && card.key !== null && last?.started?.key === last?.key && last?.key !== card.key;
      const seen = running.filter(({ tag }) => noted.has(tag)).map((on) => on.token);
      const before =
        isNextTrip && last?.live && seen.length ? { state: JSON.parse(last.live) as LiveActivityState, tokens: new Set(seen) } : undefined;
      const out = await nudgeUser(
        env,
        userId,
        nudgeOf(card, {
          urgent,
          lang,
          phaseChanged: isUnsure || last?.phase !== now.phase,
          startLive,
          startedFor: await this.shownOrEnded(live.trip, now.started),
          before,
        }),
        nowMs,
      );
      if (startLive && now.started) now.started = withStarts(now.started, out);
      if (out.sent > 0 || out.failed === 0) {
        await note(now, 'nudge');
      } else {
        unsent = true;
        await note(now, 'nothing');
      }
    } else if (apns && last && last.live !== now.live) {
      const out = await updateLive(
        env,
        userId,
        { answer: card.answer, lang, answerIn, clockChosen },
        card.key === null || live.phase === 'arrived' ? 'end' : 'update',
        nowMs,
      );
      if (out.sent > 0 || out.failed === 0) {
        await note(now, 'live');
      } else unsent = true;
    }
    if (unsent && !card.key) throw new Error('trip end not sent');
    if (crossed) return soon;
    const next = card.wakeAt === null ? null : Math.max(card.wakeAt, nowMs + MIN_WAKE_GAP_MS);
    if (unsent && unsure && isUnsure) {
      await this.state.blockConcurrencyWhile(async () => {
        if (!(await this.cleared())) await this.storage.put('unsure', { ...unsure, fails: unsure.fails + 1 });
      });
      const again = nowMs + Math.min(MIN_WAKE_GAP_MS * 2 ** unsure.fails, MAX_RETRY_GAP_MS);
      return { next: next === null ? again : Math.min(next, again), seen };
    }
    return { next: card.key ? next : null, seen };
  }

  private async cleared(): Promise<boolean> {
    if (await this.storage.get<boolean>('gone')) return true;
    return (await this.storage.get<number>('deleteAt')) === undefined;
  }

  private async storedDay(): Promise<DayRecord | null> {
    return (await this.storage.get<DayRecord>('day')) ?? null;
  }

  private async putDay(day: DayRecord): Promise<void> {
    await this.storage.put({ day, row: owedAfter(await this.storage.get<Row>('row')) });
  }

  private async oweRowAgain(): Promise<void> {
    const { row, day } = await this.rowState();
    if (day) await this.storage.put('row', owedAfter(row));
  }

  private writeRow(): Promise<boolean> {
    const run = this.rowQueue.then(() => this.sendRow());
    this.rowQueue = run.catch(() => false);
    return run;
  }

  private async rowed(again: boolean): Promise<Rowed> {
    if (again) await this.state.blockConcurrencyWhile(() => this.oweRowAgain());
    const written = await this.writeRow();
    return { written, rev: (await this.storage.get<Row>('row'))?.rev ?? 0 };
  }

  private async sendRow(): Promise<boolean> {
    const db = this.env?.DB;
    const { row, day, userId } = await this.rowState();
    if (!row?.owed) return true;
    if (!db || !day || !userId) return false;
    try {
      await within(ROW_TIMEOUT_MS, writeDayRow(db, userId, day, row.rev), rowLate);
    } catch (err) {
      console.error('trip row not written', err instanceof Error ? err.message : typeof err);
      return false;
    }
    await this.state.blockConcurrencyWhile(async () => {
      if ((await this.storage.get<Row>('row'))?.rev === row.rev) await this.storage.put('row', { rev: row.rev, owed: false });
    });
    return true;
  }

  private async rowState(): Promise<{ row?: Row; day?: DayRecord; userId?: string }> {
    const kept = await this.storage.get<unknown>(['row', 'day', 'userId']);
    return Object.fromEntries(kept) as { row?: Row; day?: DayRecord; userId?: string };
  }

  private async keepRow(): Promise<void> {
    if (!this.env?.DB || (await this.writeRow()) || this.rowRetrying) return;
    this.rowRetrying = true;
    try {
      if (readsDayRows(this.env)) await this.wakeForRow();
      for (const ms of ROW_RETRY_MS) {
        await wait(ms);
        if (await this.writeRow()) return;
      }
    } finally {
      this.rowRetrying = false;
    }
  }

  private async wakeForRow(): Promise<void> {
    await this.state.blockConcurrencyWhile(async () => {
      if (await this.cleared()) return;
      await this.storage.put('rowAt', Date.now() + ROW_WAKE_MS);
      await this.arm();
    });
  }

  private async endRow(userId: string, date: string): Promise<void> {
    const db = this.env?.DB;
    if (!db) return;
    try {
      await within(ROW_TIMEOUT_MS, endDayRow(db, userId, date), rowLate);
    } catch (err) {
      console.error('trip row not ended', err instanceof Error ? err.message : typeof err);
    }
  }

  private async putPlan(date: string, key: string, plan: Plan, rev: number): Promise<number | null> {
    const next = today(await this.storedDay(), date);
    if (tripRev(next, key) !== rev) return null;
    next.plans = newest({ ...next.plans, [key]: plan }, MAX_DAY_PLANS);
    const r = bump(next, key);
    await this.putDay(next);
    return r;
  }

  private async arm(deleteAt?: number): Promise<void> {
    const stored = await this.storage.get<number>('deleteAt');
    if (deleteAt !== undefined && deleteAt !== stored) await this.storage.put('deleteAt', deleteAt);
    const del = deleteAt ?? stored;
    const wake = await this.storage.get<number>('wakeAt');
    const owed = await this.storage.get<number>('waking');
    const row = await this.storage.get<number>('rowAt');
    const at = Math.min(...[del, wake, owed, row].filter((x): x is number => typeof x === 'number'));
    if (Number.isFinite(at) && (await this.storage.getAlarm()) !== at) await this.storage.setAlarm(at);
  }
}

const choicesOf = (day: DayRecord | null, key: string | null): { trips: string; step: string } => ({
  trips: JSON.stringify(day?.trips ?? {}),
  step: JSON.stringify((key !== null && day?.steps?.[key]) || null),
});

const saidBy = (p: Pushed): string => JSON.stringify([p.key, p.phase, Boolean(p.gone)]);

const newest = <T>(kept: Record<string, T>, most: number): Record<string, T> => Object.fromEntries(Object.entries(kept).slice(-most));

function bump(day: DayRecord, key: string): number {
  const r = tripRev(day, key) + 1;
  day.revs = newest({ ...day.revs, [key]: r }, MAX_DAY_REVS);
  return r;
}

function today(day: DayRecord | null, date: string): DayRecord {
  return day && day.date === date ? day : { date, trips: {} };
}
