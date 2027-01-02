import type { Env, MeAnswer } from '../types.ts';
import { getProfile } from '../accounts/profiles.ts';
import { type ProfileRow, profileQuery } from '../accounts/accounts.ts';
import { type Profile, classesOn, isResting } from '../timetable/profile.ts';
import { type Ask, DAY_ASK, type Rider, nextFor, searchFrom } from './next.ts';
import { type DayRecord, type Plan, type TripUpdate, dayRowCurrent, knownDay, updateTrip } from './trip.ts';
import { type MeDeps, unlogged } from './answer.ts';
import { GRAPH } from './graph.ts';
import { fromStored } from '../text.ts';
import type { Card } from './card.ts';
import { type AnswerIn, type Audience, type Nudge, audienceFrom, audienceQuery, nudgeUser, pushEnabled } from '../push/push.ts';
import { withLang } from '../i18n.ts';
import { inBackground } from '../timing.ts';
import { within } from '../within.ts';

const SAVE_WAIT_MS = 1_000;

export type NextBody = MeAnswer & { card: Card; walkSpeedMs: number; searchFrom?: string | null };

export async function tripDay(
  env: Env,
  ctx: ExecutionContext,
  userId: string,
  profile: Profile,
  row: DayRecord | null | undefined,
  nowMs: number,
  asked?: Ask,
): Promise<DayRecord | null> {
  const tracked =
    Boolean(asked?.place || asked?.to) || classesOn(profile, nowMs).length > 0 || (profile.home !== null && isResting(profile, nowMs));
  if (!env.TRIPS || !tracked) return null;
  return knownDay(env, ctx, userId, row, nowMs);
}

export async function loadRider(
  env: Env,
  ctx: ExecutionContext,
  userId: string,
  nowMs: number,
  given: { profile?: Profile; day?: DayRecord | null | Promise<DayRecord | null>; row?: DayRecord | null; asked?: Ask } = {},
): Promise<Rider> {
  const profile = given.profile ?? (await getProfile(env.DB!, userId, GRAPH));
  const day = await (given.day !== undefined ? given.day : tripDay(env, ctx, userId, profile, given.row, nowMs, given.asked));
  return { userId, profile, day };
}

interface Answered {
  answer: NextBody;
  tripOver: boolean;
  clockChosen: boolean;
  answerIn: AnswerIn;
}

export type WakeNudge = Pick<Nudge, 'urgent' | 'lang' | 'phaseChanged' | 'startLive' | 'startedFor' | 'before'>;

export function nudgeOf(a: Answered, wake: WakeNudge = { urgent: false }): Nudge {
  return {
    phase: a.answer.card.phase,
    answer: a.answer,
    answerIn: a.answerIn,
    clockChosen: a.clockChosen,
    tripOver: a.tripOver,
    ...wake,
  };
}

async function requestAnswer(
  env: Env,
  ctx: ExecutionContext,
  deps: MeDeps,
  rider: Rider,
  ask: Ask,
  nowMs: number,
): Promise<{ body: NextBody; tripOver: boolean; shown: TripUpdate['pushed'] }> {
  const { body, update, trip } = await nextFor(env, ctx, deps, rider, ask, nowMs);
  if (update.items || update.plans || update.watch) {
    const notSaved = (err: unknown) => console.error('trip state not saved', err instanceof Error ? err.message : typeof err);
    const save = () => updateTrip(env, rider.userId, update, nowMs);
    if (update.items) {
      const readable = save()
        .then(() => dayRowCurrent(env, rider.userId, nowMs))
        .catch(notSaved);
      ctx.waitUntil(readable);
      await within(SAVE_WAIT_MS, readable, () => new Error('trip state is slow to save')).catch(notSaved);
    } else ctx.waitUntil(inBackground(save).catch(notSaved));
  }
  const isPlan = !ask.place && !ask.to;
  const shown: TripUpdate['pushed'] = isPlan
    ? { key: trip.key, phase: body.card.phase, at: nowMs, ...(body.card.gone ? { gone: true } : {}) }
    : undefined;
  return { body, tripOver: isPlan && trip.key === null, shown };
}

export async function answerRequest(
  env: Env,
  ctx: ExecutionContext,
  deps: MeDeps,
  rider: Rider,
  ask: Ask,
  nowMs: number,
  nudgeFrom?: string,
  readable: Promise<boolean> = Promise.resolve(true),
): Promise<NextBody> {
  const { body, tripOver, shown } = await requestAnswer(env, ctx, deps, rider, ask, nowMs);
  if (!(await readable)) throw new Error('trip change not readable yet');
  if (nudgeFrom !== undefined) {
    const nudge = nudgeOf({
      answer: body,
      tripOver,
      clockChosen: rider.profile.clock !== 'auto',
      answerIn: reword(env, ctx, deps, rider, ask, nowMs),
    });
    inBackground(() => nudgeOthers(env, ctx, rider.userId, nudge, nowMs, nudgeFrom, shown));
  }
  return { ...body, searchFrom: searchFrom(rider, ask, nowMs) };
}

function nudgeOthers(
  env: Env,
  ctx: ExecutionContext,
  userId: string,
  nudge: Nudge,
  nowMs: number,
  exceptTokenHash: string,
  shown: TripUpdate['pushed'],
): void {
  const note = shown && shown.phase !== 'due' && shown.phase !== 'missed' && pushEnabled(env) ? shown : undefined;
  ctx.waitUntil(
    nudgeUser(env, userId, nudge, nowMs, exceptTokenHash).then(async (out) => {
      if (!note || (out.sent === 0 && out.failed > 0)) return;
      await updateTrip(env, userId, { pushed: note }, nowMs).catch((err: unknown) =>
        console.error('trip push not noted', err instanceof Error ? err.message : typeof err),
      );
    }),
  );
}

export function reword(env: Env, ctx: ExecutionContext, deps: MeDeps, rider: Rider, ask: Ask, nowMs: number): AnswerIn {
  return (l, h12) => withLang(l, () => nextFor(env, ctx, unlogged(deps), rider, { ...ask, h12 }, nowMs)).then((r) => r.body);
}

export interface WakeCard extends Answered {
  key: string | null;
  wakeAt: number | null;
}

export interface WakeRows {
  userId: string;
  audience: Audience;
  profile: D1Result;
}

export async function loadWake(env: Env, userId: string): Promise<WakeRows> {
  const db = env.DB!;
  const [audience, profile] = await db.batch([audienceQuery(db, userId), profileQuery(db, userId)]);
  return { userId, audience: audienceFrom(env, audience), profile };
}

export async function answerWake(
  env: Env,
  ctx: ExecutionContext,
  deps: MeDeps,
  rows: WakeRows,
  day: DayRecord | null,
  nowMs: number,
  opts: { savePlan: (key: string, plan: Plan) => Promise<void>; h12?: boolean },
): Promise<WakeCard | null> {
  const [saved] = rows.profile.results as ProfileRow[];
  const profile = await getProfile(env.DB!, rows.userId, GRAPH, saved ? fromStored(saved.json) : null);
  if (!classesOn(profile, nowMs).length) return null;
  const rider: Rider = { userId: rows.userId, profile, day };
  const ask = { ...DAY_ASK, h12: opts.h12 ?? false };
  const { body, trip, update, wakeAt } = await nextFor(env, ctx, unlogged(deps), rider, ask, nowMs);
  for (const [key, plan] of Object.entries(update.plans ?? {})) if (plan) ctx.waitUntil(opts.savePlan(key, plan));
  return {
    answer: body,
    tripOver: trip.key === null,
    clockChosen: profile.clock !== 'auto',
    answerIn: reword(env, ctx, deps, rider, ask, nowMs),
    key: trip.key,
    wakeAt,
  };
}
