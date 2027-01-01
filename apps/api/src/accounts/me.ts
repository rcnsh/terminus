import { sendFailure } from '../ops/mail.ts';
import { mailFeedback, parseFeedback, saveFeedback } from '../ops/feedback.ts';
import { logNextTook } from '../ops/analytics.ts';
import { forOldApps } from '../answer/oldapps.ts';
import type { Env, Graph, GraphIndex, Stop, StopArrivals } from '../types.ts';
import {
  ACCOUNT_TTL,
  NO_CLIENT,
  type SessionInfo,
  authenticate,
  clientFrom,
  clientOutdated,
  UPDATE_REQUIRED,
  createAnonymous,
  exportAccount,
  loadProfileJson,
  loadProfileRow,
  tokenFrom,
  hasSessionCookie,
  createAnonymousWeb,
  renewWebSession,
  saveProfileJson,
  saveProfileIf,
  sessionCookie,
  PLATFORMS,
  ProfileTooBig,
  ACCOUNT_HEADER,
  accountTag,
  signsInByCookie,
} from './accounts.ts';
import { browserName } from './browser.ts';
import {
  type Joining,
  MAX_DEVICES,
  MAX_WATCHES,
  codeMaker,
  createPairCode,
  deleteAccount,
  endReplaced,
  giveRestoreTicket,
  isPhone,
  isWatch,
  leave,
  unpair,
  listDevices,
  normalizePairCode,
  redeemPairCode,
  redeemRestoreTicket,
  removeDevice,
} from './devices.ts';
import {
  PROFILE_LIMITS,
  type Profile,
  profileReply,
  classKey,
  shortcuts,
  HOME_PLACE,
  HOME_TRIP,
  rememberStops,
  classesOn,
  nameOr,
  parseProfile,
  reimportReason,
  type ReadableImport,
  withReadableWeeks,
} from '../timetable/profile.ts';
import { askOf, hour12, planned, resolveTo, searchAsk } from '../answer/next.ts';
import { answerRequest, loadRider, tripDay } from '../answer/rider.ts';
import { dayPlan } from '../timetable/day.ts';
import { type MeDeps, unlogged } from '../answer/answer.ts';
import { importPreview, isApplied, isReview, isSameTimetable, listed, planImport, reviewOf } from './importing.ts';
import { getProfile, pinnable, readProfile } from './profiles.ts';
import {
  SIGNALS,
  type TripRecord,
  UNDO_LATE_MS,
  clearTrip,
  dayRowCurrent,
  dayState,
  isUndoable,
  loadDay,
  noteEnded,
  sgtDate,
  undoEndsAt,
  updateTrip,
} from '../answer/trip.ts';
import { readsDayRows } from '../answer/triprow.ts';
import { clearLiveToken, pushEnabled, setLiveToken, setPushToken, setStartToken } from '../push/push.ts';
import { formatApnsToken, looksApns, parseApnsToken } from '../push/apns.ts';
import { isTripId } from '../answer/card.ts';
import { MAX_DAY_TRIPS } from '../push/tripdo.ts';
import { WEB_PREFIX, concat, parseSubscription, vapidPublicKey, webPushEnabled } from '../push/webpush.ts';
import { ImportInputError, type ShareUrl, fetchLatest, parseShareUrl, resolveTrips } from '../timetable/nusmods.ts';
import { termName } from '../timetable/calendar.ts';
import { isDate, loadCalendar } from '../timetable/calendarsync.ts';
import { NEARBY_LATER, boardAsOf, boardAt, displayName, indexGraph, nearbyDest, nearbyRow } from '../answer/resolve.ts';
import { type ServiceBoard, departuresFrom } from '../answer/departures.ts';
import { stopVia, viaText } from '../answer/via.ts';
import { haversineM } from '../geo.ts';
import { termNoticeFor } from '../ops/monitor.ts';
import { MAX_FIX_ACC_M, WALK, sgt } from '../config.ts';
import { landmark } from '../answer/landmarks.ts';
import { GRAPH, GRAPH_PUBLIC, oppositeOrPartner, oppositeOf } from '../answer/graph.ts';
import { residenceStops } from '../answer/residences.ts';
import { MAX_KEYS, createKey, listKeys, revokeKey } from './access.ts';
import { buildingStops, footM, paceSpeed } from '../answer/walk.ts';
import { type Coords, coords, coordsFrom, json, numParam, shortDigest } from '../http.ts';
import { parseTarget } from '../answer/step.ts';
import { overLimit, refuses, retryAfter } from '../limits.ts';
import {
  type OpenCaller,
  type OperationKey,
  type OwnCaller,
  isAccountPath,
  isOpen,
  isOwn,
  limitedPerIp,
  namesAccount,
  operationAt,
  policyOf,
} from '../routes.ts';
import { type Lang, type LangPref, lang, m } from '../i18n.ts';
import { edgeCache, inBackground, timed } from '../timing.ts';
import { evenIfAbandoned, outliveRequest } from '../afterwards.ts';

const SIGN_IN_FIRST = { error: 'sign in first' };
const WRONG_CODE = { error: 'that code is wrong or has expired' };
const ANOTHER_SITE = { error: 'that request came from another site' };

const MAX_BODY_BYTES = 64 * 1024;
const MAX_PUSH_TOKEN = 2_048;

function stepTrip(profile: Profile, key: string, nowMs: number): boolean {
  if (key.startsWith('place:')) return shortcuts(profile).some((p) => `place:${p.key}` === key);
  if (key.startsWith('to:')) return resolveTo(key.slice(3)) !== null;
  return todaysTrip(profile, key, nowMs);
}

const isWayHome = (key: string) => /^home:(\d{1,4}|evening)$/.test(key) || /^gap-home:[A-Za-z0-9_-]{1,24}$/.test(key);

function todaysTrip(profile: Profile, key: string, nowMs: number): boolean {
  return isWayHome(key) || classesOn(profile, nowMs).some((t) => classKey(t) === key);
}

function fixIn(body: Record<string, unknown> | null): Coords | null {
  if (typeof body?.lat !== 'number' || typeof body.lon !== 'number') return null;
  return coords(body.lat, body.lon, typeof body.acc === 'number' ? body.acc : null);
}

function deviceName(body: Record<string, unknown> | null): string {
  if (typeof body?.name !== 'string') return '';
  const name = body.name
    .replace(/[^\p{L}\p{N} ()'_-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  return name;
}

function clientWith(req: Request, body: Record<string, unknown> | null) {
  const c = clientFrom(req);
  if (c.client) return c;
  const named = PLATFORMS.find((p) => p === body?.platform);
  return named ? { ...c, platform: named } : c;
}

export async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  const type = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') return null;
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return null;
  try {
    const text = await readCapped(req, MAX_BODY_BYTES);
    if (text === null) return null;
    const body = JSON.parse(text);
    return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function onArrival<T>(reading: Promise<T>): Promise<{ sent: T; nowMs: number }> {
  const sent = await reading;
  return { sent, nowMs: Date.now() };
}

export async function readCapped(req: Request, max: number): Promise<string | null> {
  if (!req.body) return '';
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  return new TextDecoder().decode(concat(...parts));
}

async function pushLang(db: D1Database, userId: string): Promise<Lang> {
  const chosen = ((await loadProfileJson(db, userId).catch(() => null)) as { lang?: unknown } | null)?.lang;
  return chosen === 'en' || chosen === 'zh' ? chosen : lang();
}

const stillChosen = "EXISTS (SELECT 1 FROM profiles WHERE user_id = ? AND json_extract(json, '$.lang') = ?)";

async function refreshPushLang(db: D1Database, userId: string, tokenHash: string, pref: LangPref): Promise<void> {
  try {
    if (pref === 'auto') {
      await db
        .prepare(
          `UPDATE sessions SET push_lang = ? WHERE token_hash = ? AND push_token LIKE 'apns:%' AND push_lang IS NOT ? AND ${stillChosen}`,
        )
        .bind(lang(), tokenHash, lang(), userId, pref)
        .run();
    } else {
      await db
        .prepare(
          `UPDATE sessions SET push_lang = ? WHERE user_id = ? AND push_token LIKE 'apns:%' AND push_lang IS NOT ? AND ${stillChosen}`,
        )
        .bind(pref, userId, pref, userId, pref)
        .run();
    }
  } catch (err) {
    console.error('push language not saved', err instanceof Error ? err.message : typeof err);
  }
}

const PROFILE_TRIES = 3;
const OTHER_ACCOUNT =
  'nothing was changed, because this page is not for the account this browser is signed in to. Reload the page, then try again';
const PROFILE_CHANGED = 'your settings were changed on another device; try again';

function refuseTooBig(err: unknown): Response {
  if (!(err instanceof ProfileTooBig)) throw err;
  return json({ error: 'that is too much to save: remove some classes or favourites, or shorten their names, then try again' }, 413);
}

async function changeProfile(
  db: D1Database,
  userId: string,
  graph: Graph,
  nowMs: number,
  change: (p: Profile, version: number | null) => Profile | Response | Promise<Profile | Response>,
): Promise<{ profile: Profile; version: number } | Response> {
  for (let i = 0; i < PROFILE_TRIES; i++) {
    const row = await loadProfileRow(db, userId);
    const next = await change(await getProfile(db, userId, graph, row?.json ?? null), row?.updated ?? null);
    if (next instanceof Response) return next;
    const version = await saveProfileIf(db, userId, next, nowMs, row?.updated ?? null);
    if (version !== null) return { profile: next, version };
  }
  return json({ error: PROFILE_CHANGED }, 409);
}

export function ifMatchVersion(req: Request): number | null | undefined {
  const m = /^\s*(?:W\/)?"(\d{1,16})"\s*$/.exec(req.headers.get('if-match') ?? '');
  if (!m) return undefined;
  const v = Number(m[1]);
  return v === 0 ? null : v;
}

const versionTag = (v: number | null | undefined) => `"${v ?? 0}"`;

interface OpenContext {
  req: Request;
  url: URL;
  env: Env;
  nowMs: number;
  db: D1Database;
}

type OpenHandler = (c: OpenContext) => Promise<Response>;

interface MeContext extends OpenContext {
  ctx: ExecutionContext;
  deps: MeDeps;
  session: SessionInfo;
  rest: string;
}

type OwnHandler = (c: MeContext) => Promise<Response>;

const NOT_THIS_ACCOUNT = { error: OTHER_ACCOUNT, otherAccount: true };

async function isForAnotherAccount(named: string | null, mustName: boolean, userId: string): Promise<boolean> {
  return named === null ? mustName : named !== (await accountTag(userId));
}

const forget = (env: Env, leaving: Promise<string | null>): Promise<string | null> =>
  evenIfAbandoned(leaving.then(async (gone) => (gone && (await clearTrip(env, gone)), gone)));

async function whoAsks(env: Env, db: D1Database, nowMs: number, asking: Promise<SessionInfo | null>): Promise<SessionInfo | null> {
  const session = await asking;
  if (session?.replaces)
    outliveRequest(
      inBackground(() => forget(env, endReplaced(db, session, nowMs))).catch((err) =>
        console.error('replaced session not ended:', err instanceof Error ? err.message : String(err)),
      ),
    );
  return session;
}

async function browserSession({ req, env, db }: OpenContext, nowMs: number): Promise<{ current: SessionInfo | null; refused: boolean }> {
  const current = signsInByCookie(req) ? await whoAsks(env, db, nowMs, authenticate(db, req, nowMs)) : null;
  return { current, refused: current !== null && (await isForAnotherAccount(req.headers.get(ACCOUNT_HEADER), true, current.user.id)) };
}

function reimportState(profile: Profile, nowMs: number) {
  const reason = reimportReason(profile, nowMs);
  return { needsReimport: reason !== null, reimportReason: reason };
}

async function meReply(
  { kind, saved, devices, hasRestoreTicket = false }: Pick<SessionInfo, 'kind' | 'hasRestoreTicket'> & { saved: boolean; devices: number },
  profile: Profile,
  nowMs: number,
  web?: { token: string; userId: string } | null,
) {
  return {
    kind,
    devices,
    hasRestoreTicket,
    ...reimportState(profile, nowMs),
    term: profile.term ? termName(profile.term) : null,
    ...(web && { sessionTag: await shortDigest(`setup:${web.token}`), accountTag: await accountTag(web.userId) }),
    onboarding: onboardingFor(saved, profile.seen),
  };
}

async function newAccountSetup(kind: SessionInfo['kind'], nowMs: number, web?: { token: string; userId: string }) {
  const profile = readProfile(null, GRAPH);
  return {
    me: await meReply({ kind, saved: false, devices: 1 }, profile, nowMs, web),
    profile: profileReply(profile),
    profileVersion: versionTag(null),
  };
}

async function importsBusy(env: Env, key: string): Promise<Response | null> {
  if (!(await refuses(env.RL_AUTH, key))) return null;
  return json({ error: 'too many attempts, try again in a minute' }, 429, retryAfter());
}

interface ShareLink {
  share: string;
  parsed: ShareUrl;
}

function shareIn(body: Record<string, unknown> | null): ShareLink | Response {
  const share = typeof body?.share === 'string' ? body.share.trim() : '';
  let parsed;
  try {
    parsed = parseShareUrl(share);
  } catch {
    return json({ error: 'not a valid NUSMods share link' }, 400);
  }
  return parsed.selections.length ? { share, parsed } : json({ error: 'no modules found in that link' }, 400);
}

async function readTimetable({ parsed }: ShareLink, nowMs: number, fetchImpl?: typeof fetch): Promise<ReadableImport | Response> {
  let r;
  try {
    r = withReadableWeeks(await resolveTrips(parsed, nowMs, fetchImpl));
  } catch (err) {
    if (err instanceof ImportInputError) return json({ error: err.message }, 400);
    throw err;
  }
  if (r.failed.length) return json({ error: m().nusmodsNoAnswer(r.failed.join(', ')), failed: r.failed }, 502);
  if (r.trips.length || r.unresolved.length) return r;
  const term = termName(r.term);
  const why = r.refused.length
    ? m().linkUnreadableWeeks(listed(r.refused.map((u) => u.module)))
    : r.missing.length
      ? m().modsNoClasses(r.missing.join(', '), r.missing.length !== 1, term)
      : r.outsideNetwork
        ? m().linkOutsideNetwork
        : r.online
          ? m().linkAllOnline
          : m().linkNoClasses(term);
  return json({ error: m().nothingImported(why), missing: r.missing }, 422);
}

const appliedReply = (profile: Profile, version: number | null, alreadyApplied: boolean, nowMs: number) =>
  json(
    {
      alreadyApplied,
      profile: profileReply(profile),
      unresolved: profile.unresolved.filter((u) => !u.skipped),
      term: profile.term ? termName(profile.term) : null,
      ...reimportState(profile, nowMs),
    },
    200,
    { etag: versionTag(version) },
  );

const ownProfile = (db: D1Database, { user, profile }: SessionInfo): Promise<Profile> =>
  getProfile(db, user.id, GRAPH, profile && profile.json);

const onceReadable = (env: Env, userId: string, changed: Promise<unknown>, nowMs: number): Promise<boolean> =>
  changed.then(
    () => dayRowCurrent(env, userId, nowMs),
    () => false,
  );

const OWN_HANDLERS: Record<OperationKey<OwnCaller>, OwnHandler> = {
  'DELETE /api/me': async ({ env, db, session }) => {
    if (!(await forget(env, deleteAccount(db, session)))) return json(SIGN_IN_FIRST, 401);
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) });
  },
  'GET /api/me/export': async ({ env, db, session, nowMs }) => {
    return json(await exportAccount(db, session.user.id, await loadDay(env, session.user.id, nowMs), session.tokenHash), 200, {
      'content-disposition': 'attachment; filename="terminus-export.json"',
    });
  },
  'GET /api/me': async ({ req, nowMs, db, session }) => {
    const profile = await ownProfile(db, session);
    return json(
      await meReply(
        {
          kind: session.kind,
          saved: Boolean(session.profile),
          devices: session.devices ?? 0,
          hasRestoreTicket: session.hasRestoreTicket,
        },
        profile,
        nowMs,
        session.kind === 'web' ? { token: tokenFrom(req) ?? '', userId: session.user.id } : null,
      ),
    );
  },
  'GET /api/me/profile': async ({ db, session }) => {
    const profile = await ownProfile(db, session);
    return json(profileReply(profile), 200, { etag: versionTag(session.profile?.updated) });
  },
  'PUT /api/me/profile': async ({ req, env, ctx, nowMs, db, session }) => {
    const body = await readJson(req);
    if (!body) return json({ error: 'send the profile as JSON' }, 400);
    const idx = indexGraph(GRAPH);
    const r = parseProfile(
      body,
      (c) => idx.byCode.has(c),
      (c) => idx.byCode.has(c) || landmark(c) !== null,
      pinnable(GRAPH),
    );
    if (!r.ok) return json({ error: r.error }, 400);
    if (r.profile.trips.length) rememberStops(r.profile, readProfile(session.profile?.json, GRAPH));
    r.profile.once = r.profile.once.filter((o) => o.date >= sgtDate(nowMs));
    const scheduledWalk = classesOn(r.profile, nowMs).some((c) => c.place && r.profile.home?.stops.includes(c.to));
    const previous = scheduledWalk && env.TRIPS ? await ownProfile(db, session) : null;
    const from = ifMatchVersion(req);
    const version =
      from === undefined
        ? await saveProfileJson(db, session.user.id, r.profile, nowMs)
        : await saveProfileIf(db, session.user.id, r.profile, nowMs, from);
    if (version === null) return json({ error: PROFILE_CHANGED }, 412);
    if (previous && (previous.walkPace !== r.profile.walkPace || previous.homeWalkMin !== r.profile.homeWalkMin)) {
      const { walkPace, homeWalkMin } = r.profile;
      const watch = pushEnabled(env) ? { userId: session.user.id, at: nowMs } : undefined;
      await updateTrip(env, session.user.id, { retime: { walkPace, homeWalkMin, at: nowMs }, watch }, nowMs).catch((err: unknown) =>
        console.error('trip retiming failed', err instanceof Error ? err.message : typeof err),
      );
    }
    ctx.waitUntil(inBackground(() => refreshPushLang(db, session.user.id, session.tokenHash, r.profile.lang)));
    return json(profileReply(r.profile), 200, { etag: versionTag(version) });
  },
  'POST /api/me/once': async ({ req, url, env, ctx, nowMs, deps, db, session }) => {
    const body = await readJson(req);
    const changed = await changeProfile(db, session.user.id, GRAPH, nowMs, (profile) => {
      const saved = typeof body?.place === 'string' ? shortcuts(profile).find((p) => p.key === body.place) : undefined;
      const dest = saved ? { to: saved.to, label: saved.label } : typeof body?.to === 'string' ? resolveTo(body.to) : null;
      if (!dest) return json({ error: "send place (a favourite's key) or to (a stop, place or room code)" }, 400);
      const atMin = body?.atMin;
      if (typeof atMin !== 'number' || !Number.isInteger(atMin) || atMin < 0 || atMin > 1439)
        return json({ error: 'atMin must be minutes past midnight, Singapore time' }, 400);
      const today = sgtDate(nowMs);
      const date = typeof body?.date === 'string' ? body.date : today;
      if (!isDate(date) || date < today || date > sgtDate(nowMs + 7 * 86_400_000))
        return json({ error: 'date must be today or within the next week (YYYY-MM-DD)' }, 400);
      if (date === today && atMin <= sgt(nowMs).minutes) return json({ error: 'that time has passed today' }, 400);
      const given = typeof body?.label === 'string' && body.label.trim() ? body.label : dest.label;
      const label = nameOr(given, PROFILE_LIMITS.label, '');
      if (!label) return json({ error: 'label must be 1-60 characters' }, 400);
      const home = saved?.key === HOME_PLACE;
      const prior = home && profile.once.find((o) => o.home && o.date === date && o.arriveByMin === atMin);
      const to = prior ? prior.to : dest.to;
      const once = profile.once.filter((o) => o.date >= today && !(o.date === date && o.arriveByMin === atMin && o.to === to));
      if (once.length >= PROFILE_LIMITS.once) return json({ error: m().tooManyOnce(PROFILE_LIMITS.once) }, 400);
      once.push({ date, arriveByMin: atMin, to, label, ...(home ? { home: true } : {}) });
      once.sort((a, b) => a.date.localeCompare(b.date) || a.arriveByMin - b.arriveByMin);
      return { ...profile, once };
    });
    if (changed instanceof Response) return changed;
    const asked = askOf(url);
    const rider = await loadRider(env, ctx, session.user.id, nowMs, { profile: changed.profile, row: session.day, asked });
    return json(forOldApps(req, await answerRequest(env, ctx, deps, rider, asked, nowMs)));
  },
  'POST /api/me/import/preview': async ({ env, req, url, nowMs, db, session }) => {
    await ownProfile(db, session);
    const busy = await importsBusy(env, `import:${session.user.id}`);
    if (busy) return busy;
    const link = shareIn(await readJson(req));
    if (link instanceof Response) return link;
    const found = await readTimetable(link, nowMs);
    if (found instanceof Response) return found;
    const plan = planImport(await getProfile(db, session.user.id, GRAPH), found, link.share);
    return json(await importPreview(plan, askOf(url).h12));
  },
  'POST /api/me/import/apply': async ({ env, req, url, nowMs, db, session }) => {
    const userId = session.user.id;
    const row = await loadProfileRow(db, userId);
    const saved = await getProfile(db, userId, GRAPH, row?.json ?? null);
    const busy = await importsBusy(env, `apply-import:${userId}`);
    if (busy) return busy;
    const body = await readJson(req);
    const link = shareIn(body);
    if (link instanceof Response) return link;
    const review = body?.review;
    if (!isReview(review)) return json({ error: 'send share and the review from the preview of that link' }, 400);
    if (await isApplied(saved, link.share, review)) return appliedReply(saved, row?.updated ?? null, true, nowMs);
    const found = await readTimetable(link, nowMs, fetchLatest);
    if (found instanceof Response) return found;
    const changed = await changeProfile(db, userId, GRAPH, nowMs, async (profile, version) => {
      if (await isApplied(profile, link.share, review)) return appliedReply(profile, version, true, nowMs);
      const plan = planImport(profile, found, link.share);
      const current = await reviewOf(plan);
      if (current === review) return plan.next;
      const error = isSameTimetable(current, review)
        ? 'what this link imports changed after you checked it, so nothing was saved. Check it again'
        : 'your timetable changed after you checked this import, so nothing was saved. Check it again';
      return json({ error, preview: await importPreview(plan, askOf(url).h12) }, 409);
    });
    return changed instanceof Response ? changed : appliedReply(changed.profile, changed.version, false, nowMs);
  },
  'POST /api/me/import': async ({ env, req, nowMs, db, session }) => {
    const busy = await importsBusy(env, `import:${session.user.id}`);
    if (busy) return busy;
    const link = shareIn(await readJson(req));
    if (link instanceof Response) return link;
    const r = await readTimetable(link, nowMs);
    if (r instanceof Response) return r;
    let dropped = 0;
    const changed = await changeProfile(db, session.user.id, GRAPH, nowMs, (profile) => {
      const plan = planImport(profile, r, link.share);
      dropped = plan.dropped.length;
      return plan.next;
    });
    if (changed instanceof Response) return changed;
    const { profile } = changed;
    return json(
      {
        profile: profileReply(profile),
        unresolved: profile.unresolved.filter((u) => !u.skipped),
        missing: r.missing,
        online: r.online,
        outsideNetwork: r.outsideNetwork,
        term: termName(r.term),
        ...reimportState(profile, nowMs),
        ...(dropped ? { dropped } : {}),
      },
      200,
      { etag: versionTag(changed.version) },
    );
  },
  'POST /api/me/pair-code': async ({ nowMs, db, session }) => {
    const made = await createPairCode(db, session, nowMs);
    return made ? json({ ...made, issuedAt: nowMs }) : json(SIGN_IN_FIRST, 401);
  },
  'POST /api/me/restore-ticket': async ({ db, session }) => {
    const ticket = await giveRestoreTicket(db, session.tokenHash);
    return ticket ? json({ ticket }) : json({ error: 'only a phone can keep a restore ticket' }, 403);
  },
  'GET /api/me/keys': async ({ db, session }) => {
    return json({ keys: await listKeys(db, session.user.id) });
  },
  'POST /api/me/keys': async ({ req, nowMs, db, session }) => {
    const body = await readJson(req);
    const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 40) : '';
    if (!name) return json({ error: 'give the key a name, so you know what uses it' }, 400);
    const made = await createKey(db, session.user.id, name, nowMs);
    if (!made) return json({ error: m().tooManyKeys(MAX_KEYS) }, 409);
    return json(made, 201);
  },
  'DELETE /api/me/keys/{id}': async ({ db, session, rest }) => {
    const ok = await revokeKey(db, session.user.id, rest);
    return ok ? json({ ok: true }) : json({ error: 'no such key' }, 404);
  },
  'GET /api/me/devices': async ({ nowMs, db, session }) => {
    return json({ devices: await listDevices(db, session.user.id, session.tokenHash, nowMs) });
  },
  'DELETE /api/me/devices/{id}': async ({ db, session, rest }) => {
    const done = await removeDevice(db, session, rest);
    if (done === 'itself') return json({ error: 'this is the device you are using: unpair it instead' }, 400);
    if (done === 'unknown') return json({ error: 'no such device' }, 404);
    return done === 'removed' ? json({ ok: true }) : json(SIGN_IN_FIRST, 401);
  },
  'GET /api/me/next': async ({ req, url, env, ctx, nowMs, deps, db, session }) => {
    const profile = await ownProfile(db, session);
    const asked = searchAsk(url, profile, nowMs);
    if ('error' in asked) return json(asked, 400);
    const rider = await loadRider(env, ctx, session.user.id, nowMs, { profile, row: session.day, asked });
    const body = await answerRequest(env, ctx, deps, rider, asked, nowMs);
    logNextTook(env, Date.now() - nowMs);
    return json(forOldApps(req, body));
  },
  'GET /api/me/day': async ({ url, env, ctx, nowMs, deps, db, session }) => {
    const profile = await ownProfile(db, session);
    const day = await tripDay(env, ctx, session.user.id, profile, session.day, nowMs);
    const { at: here, h12: clientH12 } = askOf(url);
    const h12 = hour12(clientH12, profile);
    const plan = () => dayPlan(env, ctx, nowMs, deps, profile, day, h12, here, session.user.id);
    const rounded = (n: number) => Math.round(n * 1_000) / 1_000;
    const place = day?.plans || here.lat === null ? here : { lat: rounded(here.lat), lon: rounded(here.lon) };
    return json(await dayCached(ctx, nowMs, [session.user.id, profile, day, h12, place, lang()], plan));
  },
  'POST /api/me/signal': async ({ req, url, env, ctx, nowMs, deps, db, session }) => {
    if (!env.TRIPS) return json({ error: 'trip tracking is not available' }, 503);
    const body = await readJson(req);
    const kind = SIGNALS.find((k) => k === body?.kind);
    if (!kind) return json({ error: m().signalKinds(SIGNALS.join(', ')) }, 400);
    const profile = await ownProfile(db, session);
    const asked = askOf(url);
    const here = { ...asked, at: fixIn(body) ?? asked.at };
    const day = await loadDay(env, session.user.id, nowMs);
    if (kind === 'away' || kind === 'back') {
      const { skipped, done } = dayState(day);
      const items: { key: string; rec: TripRecord | null }[] =
        kind === 'away'
          ? classesOn(profile, nowMs)
              .filter((c) => {
                const key = classKey(c);
                return !skipped.has(key) && (!done.has(key) || (day?.trips[key]?.provisional && c.arriveByMin > sgt(nowMs).minutes));
              })
              .map((c) => ({ key: classKey(c), rec: { kind: 'skipped' as const, at: nowMs, label: c.label, away: true } }))
          : Object.entries(day?.trips ?? {})
              .filter(([, r]) => r.away)
              .map(([key]) => ({ key, rec: null }));
      const changed = items.length ? updateTrip(env, session.user.id, { items }, nowMs) : null;
      const readable = changed ? onceReadable(env, session.user.id, changed, nowMs) : undefined;
      const rider = await loadRider(env, ctx, session.user.id, nowMs, { profile, day: changed ?? day });
      return json(forOldApps(req, await answerRequest(env, ctx, deps, rider, asked, nowMs, session.tokenHash, readable)));
    }
    const now = await planned(env, ctx, unlogged(deps), { userId: session.user.id, profile, day }, here, nowMs);
    const key = typeof body?.trip === 'string' && body.trip ? body.trip.slice(0, 80) : now.trip.key;
    if (!key) return json({ error: 'no trip in progress to say that about' }, 409);
    const isUndo = kind === 'reset' && Object.hasOwn(day?.trips ?? {}, key);
    if (key !== now.trip.key && !isUndo && !todaysTrip(profile, key, nowMs)) return json({ error: 'no such trip today' }, 400);
    const was = isUndo ? day!.trips[key] : null;
    if (was && !isUndoable(was)) {
      const rider = { userId: session.user.id, profile, day };
      return json(forOldApps(req, await answerRequest(env, ctx, deps, rider, asked, nowMs)));
    }
    if (was && nowMs >= undoEndsAt(was) + UNDO_LATE_MS) return json({ error: m().undoOver(was.label?.split(' @ ')[0]) }, 409);
    const label = key === now.trip.key ? now.answer.dest?.label : classesOn(profile, nowMs).find((c) => classKey(c) === key)?.label;
    const rec: TripRecord | null = kind === 'reset' ? null : { kind, at: nowMs, label };
    const changed = updateTrip(env, session.user.id, { items: [{ key, rec }] }, nowMs);
    const readable = onceReadable(env, session.user.id, changed, nowMs);
    const next = await changed;
    const rider = { userId: session.user.id, profile, day: next };
    return json(forOldApps(req, await answerRequest(env, ctx, deps, rider, asked, nowMs, session.tokenHash, readable)));
  },
  'POST /api/me/step': async ({ req, url, env, ctx, nowMs, deps, db, session }) => {
    if (!env.TRIPS) return json({ error: 'trip tracking is not available' }, 503);
    const body = await readJson(req);
    const trip = typeof body?.trip === 'string' ? body.trip : '';
    const to = parseTarget(body?.to);
    if (!trip || trip.length > 80 || (body?.to !== null && !to))
      return json(
        { error: 'send trip (card.step.trip) and to: card.step.earlier or card.step.later as it is, or null for the best bus' },
        400,
      );
    const profile = await ownProfile(db, session);
    if (!stepTrip(profile, trip, nowMs)) return json({ error: 'no such trip today' }, 400);
    const query = askOf(url);
    const at = fixIn(body) ?? query.at;
    const asked = trip.startsWith('place:')
      ? { ...query, at, place: trip.slice(6), to: null }
      : trip.startsWith('to:')
        ? { ...query, at, place: null, to: trip.slice(3) }
        : { ...query, at, place: null, to: null };
    const saved = trip === 'home:evening' ? HOME_TRIP : trip;
    const steps = saved === HOME_TRIP ? { [HOME_TRIP]: to, 'home:evening': null } : { [trip]: to };
    const keepOrigin =
      trip === HOME_TRIP || classesOn(profile, nowMs).some((c) => c.place && profile.home?.stops.includes(c.to) && classKey(c) === trip);
    const changed = updateTrip(env, session.user.id, { steps, ...(keepOrigin ? { keepOrigin: trip } : {}) }, nowMs);
    const readable = onceReadable(env, session.user.id, changed, nowMs);
    const rider = await loadRider(env, ctx, session.user.id, nowMs, { profile, day: changed });
    if (to && !rider.day?.steps?.[saved]) {
      await readable;
      return json({ error: 'too many bus choices today, reset another trip first' }, 409);
    }
    const nudgeFrom = asked.place || asked.to || isWayHome(trip) ? undefined : session.tokenHash;
    return json(forOldApps(req, await answerRequest(env, ctx, deps, rider, asked, nowMs, nudgeFrom, readable)));
  },
  'POST /api/me/push': async ({ req, env, db, session, nowMs }) => {
    const body = await readJson(req);
    if (body?.subscription !== undefined) {
      if (!webPushEnabled(env)) return json({ error: 'web push is not set up on this server' }, 503);
      const sub = parseSubscription(body.subscription);
      if (!sub) return json({ error: 'send subscription: an https endpoint with keys.p256dh and keys.auth' }, 400);
      await setPushToken(db, session.tokenHash, WEB_PREFIX + JSON.stringify(sub));
      return json({ ok: true });
    }
    const token = typeof body?.token === 'string' ? body.token.trim() : '';
    if (looksApns(token)) {
      const t = parseApnsToken(token);
      if (!t)
        return json(
          {
            error:
              'send token as apns:<hex device token>, apnsla:<hex Live Activity token> or apnsstart:<hex Live Activity start token>, with :sandbox from a development build',
          },
          400,
        );
      const alerts = typeof body?.alerts === 'boolean' ? body.alerts : null;
      const live = typeof body?.live === 'boolean' ? body.live : null;
      const activity = typeof body?.activity === 'boolean' ? body.activity : null;
      const h12 = typeof body?.h12 === 'boolean' ? body.h12 : null;
      const isToday = (id: string) => id.startsWith(`${sgtDate(nowMs)}/`);
      const ended = Array.isArray(body?.ended) ? body.ended.filter(isTripId).filter(isToday).slice(-MAX_DAY_TRIPS) : null;
      if (t.kind === 'device')
        await setPushToken(db, session.tokenHash, formatApnsToken(t), await pushLang(db, session.user.id), alerts, live, h12);
      if (ended) await noteEnded(env, session.user.id, { session: session.tokenHash, trips: ended }, nowMs);
      if (t.kind === 'live') await setLiveToken(db, session.tokenHash, formatApnsToken(t));
      else if (t.kind === 'start') await setStartToken(db, session.tokenHash, formatApnsToken(t));
      else if (activity === false) await clearLiveToken(db, session.tokenHash);
      return json({ ok: true });
    }
    if (!token || token.length > MAX_PUSH_TOKEN || token.startsWith(WEB_PREFIX))
      return json({ error: 'send token (the FCM registration token) or subscription' }, 400);
    await setPushToken(db, session.tokenHash, token);
    return json({ ok: true });
  },
  'GET /api/me/push/key': async ({ env }) => {
    const key = vapidPublicKey(env);
    return key ? json({ key }) : json({ error: 'web push is not set up on this server' }, 503);
  },
  'DELETE /api/me/push': async ({ db, session }) => {
    await setPushToken(db, session.tokenHash, null);
    return json({ ok: true });
  },
  'GET /api/me/notice': async ({ session, nowMs }) => {
    return json({ notice: termNoticeFor((session.profile?.json ?? null) as Parameters<typeof termNoticeFor>[0], nowMs) });
  },
  'POST /api/me/feedback': async ({ req, env, ctx, nowMs, db, session }) => {
    const busy = await overLimit(env, req, 'report');
    if (busy) return busy;
    const parsed = parseFeedback(await readJson(req));
    if (!parsed.ok) return json({ error: parsed.error }, 400);
    const id = await saveFeedback(db, session.user.id, session.tokenHash, parsed.value, nowMs);
    if (!id) return json({ error: "that's a lot of reports for one day; thanks, try again tomorrow" }, 409);
    ctx.waitUntil(
      inBackground(() => mailFeedback(env, id, parsed.value, nowMs)).catch((e) => console.error('feedback email failed', sendFailure(e))),
    );
    return json({ ok: true, id }, 201);
  },
  'GET /api/me/nearby': async ({ url, env, ctx, nowMs, deps, db, session }) => {
    const profile = await ownProfile(db, session);
    return nearbyFor(url, env, ctx, nowMs, deps, profile);
  },
  'GET /api/me/stops': async ({ url, env, ctx, nowMs, deps, db, session }) => {
    const profile = await ownProfile(db, session);
    return stopsFor(url, env, ctx, nowMs, deps, profile);
  },
};

const OPEN_HANDLERS: Record<OperationKey<OpenCaller>, OpenHandler> = {
  'POST /api/auth/anon': async ({ req, db }) => {
    const { sent: body, nowMs } = await onArrival(readJson(req));
    const token = await createAnonymous(db, deviceName(body), clientWith(req, body), nowMs);
    return json({ token, ...(await newAccountSetup('device', nowMs)) }, 201);
  },
  'POST /api/auth/anon/web': async (c) => {
    const { req, env, db } = c;
    const { sent: body, nowMs } = await onArrival(readJson(req));
    if ((await browserSession(c, nowMs)).refused) return json(NOT_THIS_ACCOUNT, 412);
    if (!body) return json(ANOTHER_SITE, 403);
    const busy = await overLimit(env, req, 'everyAnon');
    if (busy) return busy;
    const made = await createAnonymousWeb(db, browserName(req.headers.get('user-agent')), nowMs);
    return json({ ok: true, ...(await newAccountSetup('web', nowMs, made)) }, 201, {
      'set-cookie': sessionCookie(made.token, ACCOUNT_TTL.webSessionMs / 1000),
      'cache-control': 'no-store',
    });
  },
  'POST /api/pair/check': async ({ req, env, db }) => {
    const { sent: body, nowMs } = await onArrival(readJson(req));
    const code = normalizePairCode(body?.code);
    const maker = code && (await codeMaker(db, code, clientFrom(req), nowMs));
    if (!maker) return json(WRONG_CODE, 400);
    const session = await whoAsks(env, db, nowMs, authenticate(db, req, nowMs));
    return json({ name: maker.name, platform: maker.platform, paired: session?.user.id === maker.userId });
  },
  'POST /api/pair': async ({ req, db }) => {
    const { sent: body, nowMs } = await onArrival(readJson(req));
    const client = clientWith(req, body);
    const paired = await joinByCode(db, body, { kind: 'device', name: deviceName(body), client }, nowMs);
    return paired instanceof Response ? paired : json({ token: paired.token, activate: !isWatch(client) });
  },
  'POST /api/pair/web': async (c) => {
    const { req, db } = c;
    const { sent: body, nowMs } = await onArrival(readJson(req));
    const { current, refused } = await browserSession(c, nowMs);
    if (refused) return json(NOT_THIS_ACCOUNT, 412);
    if (!body) return json(ANOTHER_SITE, 403);
    const name = browserName(req.headers.get('user-agent'));
    const replaces = current?.kind === 'web' ? current.tokenHash : null;
    const paired = await joinByCode(db, body, { kind: 'web', name, client: NO_CLIENT, replaces }, nowMs);
    if (paired instanceof Response) return paired;
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie(paired.token, ACCOUNT_TTL.webSessionMs / 1000) });
  },
  'POST /api/restore': async ({ req, db }) => {
    const { sent: body, nowMs } = await onArrival(readJson(req));
    const client = clientWith(req, body);
    if (!isPhone(client)) return json({ error: 'only a phone can use a restore ticket' }, 400);
    const ticket = typeof body?.ticket === 'string' ? body.ticket : null;
    const restored = ticket && (await redeemRestoreTicket(db, ticket, { name: deviceName(body), client }, nowMs));
    if (!restored) return json({ error: 'that restore ticket no longer works' }, 400);
    return restored === 'full' ? tooManyDevices() : json(restored);
  },
};

const tooManyDevices = () => json({ error: m().tooManyDevices(MAX_DEVICES) }, 409);

async function joinByCode(
  db: D1Database,
  body: Record<string, unknown> | null,
  joining: Joining,
  nowMs: number,
): Promise<{ token: string } | Response> {
  const code = normalizePairCode(body?.code);
  if (!code) return json({ error: 'enter the 6-character pairing code' }, 400);
  const paired = await redeemPairCode(db, code, joining, nowMs);
  if (!paired) return json(WRONG_CODE, 400);
  if (paired !== 'full') return paired;
  const watch = joining.kind === 'device' && isWatch(joining.client);
  return watch ? json({ error: m().tooManyWatches(MAX_WATCHES) }, 409) : tooManyDevices();
}

async function endThisSession({ req, url, env, db, nowMs }: OpenContext, session: SessionInfo | null): Promise<Response> {
  if (session && signsInByCookie(req) && (await isForAnotherAccount(req.headers.get(ACCOUNT_HEADER), true, session.user.id)))
    return json(NOT_THIS_ACCOUNT, 412);
  if (session) {
    const app = session.kind === 'device' && !signsInByCookie(req);
    const replaced = app && url.searchParams.get('replaced') === '1';
    if (replaced) await forget(env, leave(db, session.tokenHash, nowMs));
    else {
      const blocked = await evenIfAbandoned(
        unpair(db, session.tokenHash, nowMs, app && url.searchParams.get('discard') === '1').then(async ({ refused, deleted }) => {
          if (deleted) await clearTrip(env, deleted);
          return refused;
        }),
      );
      if (blocked) return json({ error: 'only this device has your timetable now' }, 409);
    }
  } else {
    const guessing = tokenFrom(req) && (await overLimit(env, req, 'badToken'));
    if (guessing) return guessing;
  }
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) });
}

async function keepCookie({ req, db, nowMs }: OpenContext, session: SessionInfo, res: Response): Promise<void> {
  if (!signsInByCookie(req) || res.headers.has('set-cookie')) return;
  try {
    if (await renewWebSession(db, session, nowMs))
      res.headers.set('set-cookie', sessionCookie(tokenFrom(req)!, ACCOUNT_TTL.webSessionMs / 1000));
  } catch (err) {
    console.error('browser session not renewed:', err instanceof Error ? err.message : String(err));
  }
}

export async function handleMe(
  req: Request,
  url: URL,
  env: Env,
  ctx: ExecutionContext,
  nowMs: number,
  deps: MeDeps,
): Promise<Response | null> {
  const path = url.pathname;
  if (!isAccountPath(path)) return null;
  const db = env.DB;
  if (!db) return json({ error: 'accounts are not configured' }, 503);
  const fetchSite = req.headers.get('sec-fetch-site');
  if (
    req.method !== 'GET' &&
    req.method !== 'HEAD' &&
    req.method !== 'OPTIONS' &&
    fetchSite &&
    fetchSite !== 'same-origin' &&
    fetchSite !== 'none'
  ) {
    const bearer = req.headers.get('authorization')?.startsWith('Bearer ') || req.headers.has('x-api-key');
    if (policyOf(path)?.setsSession || (!bearer && hasSessionCookie(req))) return json(ANOTHER_SITE, 403);
  }

  const origin = req.headers.get('origin');
  if (path === '/api/auth/logout' && !fetchSite && origin && origin !== url.origin) return json(ANOTHER_SITE, 403);

  const over = limitedPerIp(path) ? await overLimit(env, req, 'ip') : null;
  if (over) return over;

  const asked = operationAt(req.method, path);
  const operation = asked?.operation;
  const open = { req, url, env, db, nowMs };
  if (asked && operation && isOpen(operation)) {
    for (const limit of operation.limits) {
      const refused = await overLimit(env, req, limit);
      if (refused) return refused;
    }
    return OPEN_HANDLERS[asked.key as OperationKey<OpenCaller>](open);
  }

  const byCookie = signsInByCookie(req);
  if (asked?.key === 'GET /api/me' && !byCookie && url.searchParams.get('verify') === '1') return json(UPDATE_REQUIRED, 426);

  const own = operation && isOwn(operation) ? operation : null;
  const session = await timed('auth', () =>
    whoAsks(
      env,
      db,
      nowMs,
      authenticate(db, req, nowMs, ctx, {
        withProfile: own?.readsProfile,
        withDevices: own?.countsDevices,
        ending: operation?.caller === 'anyoneOrSession',
        activating: asked?.key === 'GET /api/me' && !byCookie && url.searchParams.get('activate') === '1',
        dayOf: own?.readsDay && readsDayRows(env) ? sgtDate(nowMs) : null,
        copiesFor: env,
      }),
    ),
  );
  if (session) await loadCalendar(env, nowMs);

  if (operation?.caller === 'anyoneOrSession') return endThisSession(open, session);

  if (!session) return (tokenFrom(req) && (await overLimit(env, req, 'badToken'))) || json(SIGN_IN_FIRST, 401);
  if (!own?.leaving && (await clientOutdated(env, req, nowMs))) return json(UPDATE_REQUIRED, 426);

  if (await refuses(env.RL_ME, `me:${session.user.id}`)) return json({ error: 'too many requests, slow down' }, 429, retryAfter());
  if (!asked || !own) return json({ error: 'not found' }, 404);
  if (own.managesSetup && session.watch) return json({ error: 'do this on your iPhone' }, 403);
  if (own.caller === 'web' && session.kind !== 'web') return json({ error: 'do this from the account page' }, 403);
  const named = req.headers.get(ACCOUNT_HEADER) ?? (own.followedAsLink ? url.searchParams.get('account') : null);
  const mustName = byCookie && (req.method !== 'GET' || own.followedAsLink === true);
  if (namesAccount(own) && (await isForAnotherAccount(named, mustName, session.user.id))) return json(NOT_THIS_ACCOUNT, 412);
  const handler = OWN_HANDLERS[asked.key as OperationKey<OwnCaller>];
  const res = await handler({ ...open, ctx, deps, session, rest: asked.rest }).catch(refuseTooBig);
  if (asked.key === 'GET /api/me' && req.headers.get('x-terminus-renew') === '1') await keepCookie(open, session, res);
  if (own.saysAccount && byCookie && res.ok) res.headers.set(ACCOUNT_HEADER, named ?? (await accountTag(session.user.id)));
  return res;
}

async function dayCached<T>(ctx: ExecutionContext, nowMs: number, inputs: unknown[], plan: () => Promise<T>): Promise<T> {
  const seed = JSON.stringify([...inputs, Math.floor(nowMs / 60_000)]);
  const key = new Request(`https://terminus.internal/day/${await shortDigest(seed, 32)}`);
  const cache = typeof caches === 'undefined' ? null : edgeCache();
  const kept = await timed('gate', async () => {
    const hit = await cache?.match(key).catch(() => undefined);
    return hit ? { plan: (await hit.json()) as T } : null;
  });
  if (kept) return kept.plan;
  const fresh = await plan();
  if (cache)
    ctx.waitUntil(
      inBackground(() =>
        cache.put(
          key,
          new Response(JSON.stringify(fresh), { headers: { 'content-type': 'application/json', 'cache-control': 'max-age=60' } }),
        ),
      ).catch(() => {}),
    );
  return fresh;
}

export function onboardingFor(hasProfile: boolean, seen: string[]): 'full' | null {
  return !hasProfile && !seen.includes('onboarding') ? 'full' : null;
}

function nearbyStop<T extends object>(
  graph: Graph,
  idx: GraphIndex,
  stop: Stop,
  sa: StopArrivals,
  nowMs: number,
  stopped: boolean,
  where: T,
) {
  const boards = new Map<string, ServiceBoard>();
  const board = boardAt(graph, idx, stop.code, sa, nowMs, { stopped, boards });
  const via = stopVia(board);
  return {
    stop: { code: stop.code, name: stop.name, longName: displayName(stop, stop.code) },
    ...oppositeOf(stop, idx.byCode),
    ...where,
    available: sa.available !== false,
    via,
    viaText: viaText(via),
    board: board.map((r) => ({
      ...nearbyRow(
        r,
        nowMs,
        !r.paid && r.etaS != null
          ? departuresFrom(graph, boards.get(r.svc), r.svc, { now: nowMs, from: nowMs, max: NEARBY_LATER + 3 })
          : [],
      ),
      ...nearbyDest(idx, r.svc, stop.code, r.via, r.towards),
    })),
  };
}

const STOPS_MAX = 8;

const stopsReply = (stops: unknown[], arrivals: (StopArrivals | undefined)[], nowMs: number, more: object = {}) =>
  json({ ...more, stops, asOf: new Date(boardAsOf(arrivals, nowMs)).toISOString() });

function nearbyOrigin(home: Stop | null, isApproximate: boolean) {
  if (!home) return { kind: 'here' };
  const { nearHome, nearHomeStop, locationApproximate, locationUnavailable } = m();
  return {
    kind: 'home',
    label: nearHome,
    text: nearHomeStop(home.name),
    why: isApproximate ? locationApproximate : locationUnavailable,
  };
}

async function stopsFor(url: URL, env: Env, ctx: ExecutionContext, nowMs: number, deps: MeDeps, profile: Profile) {
  const asked = (url.searchParams.get('codes') ?? '')
    .split(',')
    .map((c) => c.trim().toUpperCase())
    .filter((c, i, all) => c && all.indexOf(c) === i);
  if (!asked.length) return json({ error: 'codes is required' }, 400);
  if (asked.length > STOPS_MAX) return json({ error: 'too many stops at once' }, 400);
  const shuttles = { graph: GRAPH, idx: indexGraph(GRAPH) };
  const pub = { graph: GRAPH_PUBLIC, idx: indexGraph(GRAPH_PUBLIC) };
  const usual = profile.publicBuses ? pub : shuttles;
  const found = asked
    .map((code) => {
      const g = shuttles.idx.byCode.has(code) ? usual : pub;
      return { ...g, stop: g.idx.byCode.get(code) };
    })
    .filter((f): f is typeof f & { stop: Stop } => Boolean(f.stop));
  const byStop = new Map<string, StopArrivals>();
  const read = await Promise.all(
    [shuttles, pub].map(({ graph }) => {
      const codes = found.filter((f) => f.graph === graph).map((f) => f.stop.code);
      return codes.length ? deps.collectArrivals(env, ctx, codes, nowMs, graph) : new Map<string, StopArrivals>();
    }),
  );
  for (const m of read) for (const [k, v] of m) byStop.set(k, v);
  const { lat, lon } = coordsFrom(url);
  const stopped = url.searchParams.get('stopped') === '1';
  const homeWalk = profile.home ? { stops: profile.home.stops, m: profile.homeWalkMin * 60 * paceSpeed(profile.walkPace) } : null;
  const inside =
    lat === null || lon === null
      ? null
      : (residenceStops(lat, lon, usual.idx.byCode, homeWalk) ?? buildingStops(lat, lon, usual.idx.byCode));
  const walkM = (stop: Stop): number | null =>
    lat === null || lon === null ? null : (inside?.find((c) => c.stop.code === stop.code)?.footM ?? footM(lat, lon, stop));
  const stops = found.map(({ graph, idx, stop }) => {
    const m = walkM(stop);
    return nearbyStop(graph, idx, stop, byStop.get(stop.code)!, nowMs, stopped, {
      walkS: m === null ? null : Math.round(m / paceSpeed(profile.walkPace)),
    });
  });
  const arrivals = found.map((f) => byStop.get(f.stop.code));
  return stopsReply(stops, arrivals, nowMs);
}

async function nearbyFor(url: URL, env: Env, ctx: ExecutionContext, nowMs: number, deps: MeDeps, profile: Profile) {
  let { lat, lon } = coordsFrom(url);
  const graph = profile.publicBuses ? GRAPH_PUBLIC : GRAPH;
  const homeStop = profile.home ? indexGraph(graph).byCode.get(profile.home.stops[0]) : undefined;
  const isApproximate = (numParam(url, 'acc') ?? 0) > MAX_FIX_ACC_M;
  const home = lat === null ? (homeStop ?? null) : null;
  if (home) ({ lat, lon } = home);
  if (lat === null || lon === null)
    return json(
      {
        error: isApproximate
          ? 'your location is only approximate, so add a home stop in Settings'
          : 'turn on location, or add a home stop in Settings',
      },
      400,
    );

  const idx = indexGraph(graph);
  const ranked = graph.stops
    .map((stop) => ({ stop, distM: haversineM(lat!, lon!, stop.lat, stop.lon), footM: footM(lat!, lon!, stop) }))
    .sort((a, b) => a.distM - b.distM);
  const near = ranked.filter((c) => c.distM <= WALK.maxRadiusM).slice(0, WALK.maxCandidates);
  const homeWalk = profile.home ? { stops: profile.home.stops, m: profile.homeWalkMin * 60 * paceSpeed(profile.walkPace) } : null;
  const inside = residenceStops(lat, lon, idx.byCode, homeWalk) ?? buildingStops(lat, lon, idx.byCode);
  const picked = inside?.slice(0, WALK.maxCandidates) ?? (near.length ? near : ranked.slice(0, 1));
  const otherCode = picked[0] ? oppositeOrPartner(picked[0].stop) : null;
  const other = otherCode ? ranked.find((c) => c.stop.code === otherCode) : undefined;
  if (other && !picked.some((c) => c.stop.code === other.stop.code)) picked.push(other);

  const byStop = await deps.collectArrivals(
    env,
    ctx,
    picked.map((c) => c.stop.code),
    nowMs,
    graph,
  );
  const stopped = url.searchParams.get('stopped') === '1';
  const stops = picked.map(({ stop, distM, footM: foot }) =>
    nearbyStop(graph, idx, stop, byStop.get(stop.code)!, nowMs, stopped, {
      distM: home ? null : Math.round(distM),
      walkS: home ? null : Math.round(foot / paceSpeed(profile.walkPace)),
    }),
  );
  const arrivals = picked.map((c) => byStop.get(c.stop.code));
  return stopsReply(stops, arrivals, nowMs, { origin: nearbyOrigin(home, isApproximate) });
}
