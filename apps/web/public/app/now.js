import { store } from '/assets/ui.js';
import { clock as clockText, sgtDate, t } from '/account/dom.js';
import { fromEarlierDay, isStale } from '/account/freshness.js';
import { offlineNext } from '/app/offline.js';
import { asShown, believe, isDayOff, isOut, stamp } from '/app/pressed.js';
import { PULL_FRESH_MS, fixQuery, isUsable, markWaitMs, refreshAgain, slowRetryMs, staleText } from '/app/timing.js';

export const PLAN = { kind: 'plan' };
export const LIST_MS = 120_000;
export const FROM_ANOTHER_DAY = () => t('The last update saved here is from another day.');
export const isOldOffline = (c, date) => Boolean(c.offline) && c.date !== date;

export const isAdjusted = (dest) => Boolean(dest.from || dest.arriveBy);
export const withEnds = ({ from: _from, arriveBy: _by, ...dest }, { from = null, arriveBy = null }) => ({
  ...dest,
  ...(from && { from }),
  ...(arriveBy && { arriveBy }),
});
const paramsOf = ({ kind, key, to, from, arriveBy }) => ({
  ...(kind === 'place' ? { place: key } : kind === 'stop' ? { to } : {}),
  ...(from && (from.kind === 'place' ? { fromPlace: from.key } : { from: from.to })),
  ...(arriveBy && { arriveBy }),
});

const checking = () => ({ text: t('Checking…'), loading: true });
const seenKey = (to) => JSON.stringify(to);
const hasRows = (plan) => (plan?.items ?? []).length > 0;
const shownOf = (plan) => plan && asShown({ ...plan.data, asked: plan.asked });
const view = ({ get, subscribe }) => ({ get, subscribe });

function holdDay(send) {
  let isSettled = false;
  let settle;
  const asked = new Promise((resolve) => (settle = resolve));
  const once = (answer) => () => {
    if (isSettled) return;
    isSettled = true;
    settle(answer());
  };
  return { asked, send: once(send), drop: once(() => undefined) };
}

export function keepNow({ ask, place, clock, page, on }) {
  const to = store(PLAN);
  const card = store(checking());
  const updated = store('');
  const finding = store(false);
  const banner = store(null);
  const day = store(null);
  const dayAt = store(null);
  const side = store('awaited');
  const seen = new Map();
  const pressAnswers = new Map();

  let generation = 0;
  let pending = 0;
  let following = 0;
  let drops = 0;
  let lastPlan = null;
  let planAt = 0;
  let listNeeds = null;
  let listFailures = 0;
  let listFailedIn = 0;
  let listAskedAt = 0;
  let fetchedAt = 0;
  let fetchedFor = null;
  let stopRetry = () => {};
  let slowTries = 0;
  let stopMark = () => {};
  let markAt = -Infinity;

  const today = () => sgtDate(clock.serverNow());
  const isToday = (plan) => plan?.date === today();
  const onServerClock = (localMs) => localMs + clock.serverNow() - clock.now();
  const updatedAt = (ms) => t('Updated {0}', clockText(new Date(ms).toISOString()));

  function stale(cachedAt, failed = false) {
    if (cachedAt === null) {
      stopRetry();
      slowTries = 0;
      return void banner.set(null);
    }
    const at = clockText(new Date(onServerClock(cachedAt)).toISOString());
    if (page.isOnline()) {
      banner.set(staleText(at, { online: true, failed }));
      retrySoon();
    } else banner.set(staleText(at, { online: false }));
  }

  function retrySoon() {
    stopRetry();
    const wait = slowRetryMs(slowTries++);
    if (wait !== null) stopRetry = clock.later(() => page.isShown() && refresh({ timed: true }), wait);
  }

  function atMarks(a) {
    stopMark();
    const wait = markWaitMs(a, { now: clock.now(), serverNow: clock.serverNow(), markAt });
    if (wait === null) return;
    stopMark = clock.later(() => {
      if (!page.isShown() || pending) return;
      markAt = clock.now();
      refresh({ timed: true });
    }, wait);
  }

  function stopFollowing() {
    following = 0;
    finding.set(false);
  }

  async function refresh({ timed = false, back = false, launch = false, early = null } = {}) {
    if (timed && pending && !back) return;
    if (!launch) on.asking();
    pending++;
    try {
      return await refreshNow({ timed, waiting: !timed || back, launch, early });
    } finally {
      pending--;
    }
  }

  function showAnswer(dest, { data, cached, asked, owner }) {
    if (cached !== null) data.refreshFailed = true;
    on.drew(owner);
    seen.set(seenKey(dest), { data, asked, owner });
    card.set({ a: data, failed: cached !== null });
    stale(cached);
    if (cached === null) {
      fetchedAt = clock.now();
      fetchedFor = seenKey(dest);
      atMarks(data);
      on.fresh(data, asked);
    } else on.old();
    updated.set(updatedAt(cached === null ? clock.serverNow() : onServerClock(cached)));
    on.places(data);
  }

  const isNews = (dest, { asked }) => seenKey(dest) === seenKey(to.get()) && !(seen.get(seenKey(dest))?.asked > asked);

  function isRemoved(dest, { data, asked }) {
    const key = data?.card?.actions?.find((x) => x.id === 'skipped')?.trip ?? data?.steps?.trip ?? data?.card?.step?.trip;
    const date = sgtDate(Date.parse(data?.asOf ?? 0));
    return dest.kind === 'plan' && Boolean(key) && date === today() && isOut(key, date, asked);
  }

  const usableCard = (dest, copy) => (copy && !isRemoved(dest, copy) ? copy.data : null);

  async function askNext(dest, fix, sentAt = clock.now(), early = undefined) {
    const got = await ask('next', { ...paramsOf(dest), ...(fix && !dest.from && fixQuery(fix, sentAt)) }, early);
    const pressAnswer = pressAnswers.get(seenKey(dest));
    const next = got.cached !== null && got.asked < pressAnswer?.asked ? pressAnswer : got;
    on.answer(next.data);
    if (next.cached !== null && isRemoved(dest, next)) {
      on.places(next.data);
      throw Object.assign(new Error('the kept card is for a trip taken off today'), { isRemoved: true, label: next.data.dest?.label });
    }
    return dest.from && isUsable(fix, sentAt) ? { ...next, data: { ...next.data, searchFrom: t('Current location') } } : next;
  }

  function askDayAt(fix, sentAt, early = undefined) {
    listAskedAt = clock.now();
    return ask('day', fix ? fixQuery(fix, sentAt) : {}, early).catch(() => null);
  }

  function countListFailures(isLive, refreshed) {
    if (isLive) listFailures = 0;
    else if (listFailedIn !== refreshed) {
      listFailedIn = refreshed;
      listFailures++;
    }
  }

  function isListDue(isPlaced) {
    if (listFailures > 1) return clock.now() - listAskedAt >= LIST_MS;
    return !lastPlan || clock.now() - planAt >= LIST_MS || listNeeds === 'day' || (listNeeds === 'place' && isPlaced);
  }

  async function followFix({ mine, dest, sent, sentAt, fresh, answers, heldDay }) {
    following = mine;
    finding.set(!isUsable(sent, sentAt));
    pending++;
    try {
      const fix = await fresh;
      if (following !== mine || !page.isWanted()) return;
      if (!refreshAgain(sent, fix, sentAt)) return heldDay.send();
      heldDay.drop();
      const fixSentAt = clock.now();
      const nextAsked = askNext(dest, fix, fixSentAt);
      answers.isSecondAsked = true;
      listNeeds = 'day';
      drawDay({ mine, answers, planAsked: askDayAt(fix, fixSentAt), nextAsked, isPlaced: true, isSecond: true }).catch(() => {});
      const next = await nextAsked;
      if (following !== mine || next.cached !== null) return;
      answers.second = true;
      showAnswer(dest, next);
    } catch {
    } finally {
      pending--;
      heldDay.drop();
      if (following === mine) {
        stopFollowing();
        if (!answers.second) atMarks(card.get().a);
      }
    }
  }

  function showDay({ data, cached, asked, owner }, listAt) {
    on.drew(owner);
    const plan = { ...data, asked };
    if (cached === null) believe(plan);
    dayAt.set(listAt);
    day.set(plan);
    on.list();
  }

  async function drawDay({ mine, answers, planAsked, nextAsked, isPlaced, isSecond = false }) {
    const plan = await planAsked;
    if (plan === undefined) return;
    const listAt = plan?.cached ? onServerClock(plan.cached) : clock.serverNow();
    const isLive = plan?.cached === null;
    const usable = isLive || (plan !== null && isToday(plan.data));
    if (mine === generation && (isLive || isSecond || !answers.isSecondAsked)) countListFailures(isLive, mine);
    if (isSecond) {
      await nextAsked;
      if (!answers.second || (!isLive && day.get())) return;
      answers.secondDay = isLive;
    } else if (!page.isWide() || !hasRows(shownOf(plan))) await nextAsked;
    if (mine !== generation || (answers.secondDay && !isSecond)) return;
    if (!isLive) listNeeds = 'day';
    else if (isSecond || !answers.isSecondAsked) listNeeds = isPlaced ? null : 'place';
    if (plan) {
      lastPlan = plan;
      planAt = clock.now();
    }
    if (usable) showDay(plan, listAt);
    side.set((s) => (usable ? null : s && 'failed'));
  }

  const inTime = (dest) => (dest.arriveBy <= clock.serverNow() ? withEnds(dest, { from: dest.from }) : dest);

  function searchFrom() {
    const plan = seen.get(seenKey(PLAN))?.data;
    const shown = card.get().a;
    const fresh = (a) => a?.searchFrom && !isStale(a, clock.serverNow());
    const known = (to.get().from ? [plan, shown] : [shown, plan]).find(fresh);
    return known?.searchFrom ?? null;
  }

  function sayRefused(text) {
    stopRetry();
    on.old();
    card.set({ text });
    updated.set('');
    banner.set(null);
  }

  async function refreshNow({ timed, waiting, launch, early: earlyAsked }) {
    const mine = ++generation;
    const account = drops;
    stopFollowing();
    stopMark();
    if (inTime(to.get()) !== to.get()) to.set(inTime);
    const dest = to.get();
    const answers = { isSecondAsked: false, second: false, secondDay: false };
    try {
      const early = launch ? await earlyAsked : null;
      const found = waiting ? await place.now(early) : { sent: await place.soon(), fresh: null };
      if (mine !== generation) return;
      const { sent } = found;
      const fresh = dest.from ? null : found.fresh;
      const sentAt = early?.sentAt ?? clock.now();
      const isPlaced = isUsable(sent, sentAt);
      const askDay = !timed || isListDue(isPlaced);
      const heldDay = holdDay(() => askDayAt(sent, sentAt, early?.day));
      const isDayHeld = askDay && !early?.day && fresh !== null && !isPlaced;
      if (!askDay) heldDay.drop();
      else if (!isDayHeld) heldDay.send();
      const planAsked = askDay ? heldDay.asked : Promise.resolve(lastPlan);
      const nextAsked = askNext(dest, sent, sentAt, early?.next).then(
        (answer) => ({ next: answer }),
        (err) => ({ next: null, failure: err }),
      );
      const dayDrawn = askDay ? drawDay({ mine, answers, planAsked, nextAsked, isPlaced }) : Promise.resolve();
      const followed = fresh ? followFix({ mine, dest, sent, sentAt, fresh, answers, heldDay }) : Promise.resolve();
      const { next, failure } = await nextAsked;
      if (failure?.message === 'signed out') return stopFollowing();
      const live = next?.cached === null;
      if (live && account === drops && isNews(dest, next)) showAnswer(dest, next);
      if (mine !== generation) return;
      if (live) followed.then(() => mine === generation && on.settled());
      if (live && isDayHeld) return;
      heldDay.send();
      const plan = await planAsked;
      await dayDrawn;
      if (mine !== generation) return;
      if (live || answers.second) return;
      const standIn = dest.kind === 'plan' && (!next || isStale(next.data, clock.serverNow())) ? shownOf(plan) : null;
      const fallback = offlineNext(standIn, clock.serverNow());
      if (fallback) {
        card.set((c) => ({ offline: fallback, plan: standIn, date: today(), under: next?.data ?? c.a ?? c.under ?? null }));
        on.old();
        stale(plan.cached ?? planAt, !next);
        updated.set('');
        return;
      }
      if (failure?.isRemoved) return sayRemoved(failure, isToday(plan?.data) ? plan : null);
      if (!next) throw failure;
      if (fromEarlierDay(next.data, clock.serverNow())) {
        retrySoon();
        throw Object.assign(new Error('the only answer is from an earlier day'), { isEarlierDay: true });
      }
      showAnswer(dest, next);
    } catch (err) {
      if (err.message === 'signed out' || mine !== generation) return;
      if (err.status === 400 && isAdjusted(dest)) {
        if (dest !== to.get()) return;
        const keys = err.missingPlaces;
        if (Array.isArray(keys)) {
          const { from, ...end } = dest;
          if (keys.includes(end.key)) return choose(PLAN);
          if (keys.includes(from?.key)) return choose(end);
        }
        return sayRefused(err.message);
      }
      on.old();
      card.set((c) => {
        if (c.a) c.a.refreshFailed = true;
        if (c.a) return { ...c, failed: true };
        return isOldOffline(c, today()) || (!page.isOnline() && err.isEarlierDay)
          ? { text: FROM_ANOTHER_DAY(), isFromAnotherDay: true }
          : c;
      });
      const onlyEarlier = !page.isOnline() && (err.isEarlierDay || card.get().isFromAnotherDay);
      if (updated.get() === t('Updating…')) updated.set(updatedAt(Date.parse(card.get().a.asOf)));
      banner.set(
        page.isOnline()
          ? t("Couldn't update. Trying again soon.")
          : onlyEarlier
            ? t("You're offline. This will update when you're back online.")
            : t("You're offline and nothing has been saved yet. This will update when you're back online."),
      );
    }
  }

  function sayRemoved({ label }, plan) {
    const step = isDayOff(plan && { ...plan.data, asked: plan.asked }) ? 'away' : plan ? 'over' : 'removed';
    card.set((c) => ({ offline: { step, label }, date: today(), under: c.a ?? c.under ?? null }));
    on.old();
    updated.set('');
    if (plan) return stale(plan.cached ?? planAt, true);
    banner.set(page.isOnline() ? t("Couldn't update. Trying again soon.") : t("You're offline. This will update when you're back online."));
  }

  function drawKnown(dest, known, copy) {
    if (dest !== to.get()) return;
    if (known?.card && !fromEarlierDay(known, clock.serverNow())) {
      on.drew(copy.owner);
      card.set({ a: known });
      updated.set(isStale(known, clock.serverNow()) ? updatedAt(Date.parse(known.asOf)) : t('Updating…'));
    } else {
      card.set(checking());
      updated.set('');
    }
  }

  function drawKeptDay(copy) {
    if (day.get()) return;
    const plan = copy?.data ?? null;
    if (isToday(plan)) showDay(copy, copy.cached && onServerClock(copy.cached));
    side.set(isToday(plan) || (plan && !hasRows(plan)) ? null : 'awaited');
  }

  async function drawSeen() {
    const dest = to.get();
    const account = drops;
    const shown = seen.get(seenKey(dest));
    if (usableCard(dest, shown)) return drawKnown(dest, shown.data, shown);
    const copy = await page.keptCard(dest);
    if (account === drops && seen.get(seenKey(dest)) === shown) drawKnown(dest, usableCard(dest, copy), copy);
  }

  function choose(dest) {
    to.set(inTime(dest));
    drawSeen();
    refresh();
  }

  function took(dest, { data, from, owner }) {
    const key = seenKey(dest);
    if (from < (pressAnswers.get(key)?.from ?? 0)) return false;
    pressAnswers.set(key, { from, data, cached: clock.now(), asked: stamp(), owner });
    seen.set(key, pressAnswers.get(key));
    if (key === seenKey(to.get())) card.set({ a: data });
    return true;
  }

  async function readBack(dest) {
    const account = drops;
    const asked = stamp();
    generation++;
    stopFollowing();
    try {
      const next = await askNext(dest, await place.soon());
      if (next.cached !== null) throw new Error('only a kept card');
      if (account !== drops || !isNews(dest, next)) return null;
      showAnswer(dest, next);
      return next.data;
    } catch (err) {
      const held = seen.get(seenKey(dest));
      if (account === drops && held && !(held.asked > asked)) held.data.refreshFailed = true;
      if (account === drops && isNews(dest, { asked })) card.set((c) => (c.a ? { ...c, failed: true } : c));
      throw err;
    }
  }

  return {
    to: view(to),
    card: view(card),
    updated: view(updated),
    finding: view(finding),
    banner: view(banner),
    day: view(day),
    dayAt: view(dayAt),
    side: view(side),
    searchFrom,
    kept(dest, known, list) {
      if (card.get().loading) drawKnown(dest, usableCard(dest, known), known);
      drawKeptDay(list);
    },
    opened: (early) => refresh({ launch: true, early }),
    tick: () => page.isShown() && refresh({ timed: true }),
    cameBack: () => page.isShown() && refresh({ timed: true, back: true }),
    refresh: () => refresh(),
    async pulled() {
      if (fetchedFor === seenKey(inTime(to.get())) && clock.now() - fetchedAt < PULL_FRESH_MS) return 'fresh';
      const asked = clock.now();
      await refresh();
      return fetchedAt >= asked ? 'updated' : 'failed';
    },
    choose,
    aim(dest) {
      to.set(dest);
      drawSeen();
    },
    pressing: stopFollowing,
    took,
    readBack,
    async pressedElsewhere() {
      const dest = to.get();
      const shown = seen.get(seenKey(dest));
      if (card.get().a && shown && isRemoved(dest, shown)) drawSeen();
      await refresh();
    },
    dropped() {
      drops++;
      generation++;
      stopRetry();
      stopMark();
      markAt = -Infinity;
      slowTries = 0;
      listFailures = 0;
      listNeeds = null;
      fetchedAt = 0;
      fetchedFor = null;
      stopFollowing();
      seen.clear();
      pressAnswers.clear();
      lastPlan = null;
      to.set(PLAN);
      day.set(null);
      dayAt.set(null);
      side.set('awaited');
      card.set(checking());
      updated.set('');
      banner.set(null);
    },
  };
}
