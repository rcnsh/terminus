import { sgtDate } from '../account/dom.js';
import { CLASS_GRACE_MS } from '../account/freshness.js';

export const HOME_FOR_MS = 60 * 60_000;

export function offlineNext(day, nowMs) {
  if (!day || day.date !== sgtDate(nowMs)) return null;
  let lesson = null;
  for (const item of day.items ?? []) {
    if (item.status === 'done' || item.status === 'skipped') continue;
    const start = Date.parse(item.startsAt);
    if (item.kind === 'class') {
      if (nowMs >= start + CLASS_GRACE_MS) continue;
      if (item.onBus) return { item, step: item.line && nowMs < (Date.parse(item.onBus.arrive) || start) ? 'onBus' : 'noLeave' };
      const leave = Date.parse(item.leave?.at);
      if (Number.isNaN(leave)) return { item, step: 'noLeave' };
      return { item, step: nowMs < leave ? 'leaveBy' : 'leaveNow' };
    }
    if (item.kind === 'lesson') {
      if (nowMs < Date.parse(item.endsAt)) lesson ??= { item, step: 'lesson' };
      continue;
    }
    const end = item.endsAt ? Date.parse(item.endsAt) : start + HOME_FOR_MS;
    if (nowMs >= end) continue;
    return { item, step: 'home' };
  }
  return lesson;
}

export function offlineTurnsAt(day, nowMs) {
  const turns = (day.items ?? []).flatMap(({ startsAt, endsAt, leave, onBus }) => {
    const start = Date.parse(startsAt);
    return [start, start + CLASS_GRACE_MS, start + HOME_FOR_MS, Date.parse(endsAt), Date.parse(leave?.at), Date.parse(onBus?.arrive)];
  });
  return Math.min(...turns.filter((at) => at > nowMs));
}
