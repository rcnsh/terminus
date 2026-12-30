import type { Boarding } from '../types.ts';
import { type Plan, secondBusOf } from './trip.ts';

export const SAME_BUS_MS = 3 * 60_000;

export function planOfLeave(l: (Boarding & { at?: string }) | null | undefined, located: boolean, alightCode: string): Plan | null {
  if (!l?.svc || !l.board) return null;
  const change = secondBusOf(l, alightCode);
  if (change) {
    const first = planOfLeave(
      { ...l, change: undefined, arrive: l.change!.reach, off: undefined, offCode: l.change!.fromCode },
      located,
      l.change!.fromCode,
    )!;
    return { ...first, change };
  }
  return {
    svc: l.svc,
    stop: l.stop ?? '',
    board: l.board,
    ...(l.at ? { leave: l.at } : {}),
    ...(l.latest ? { latest: l.latest } : {}),
    ...(located ? { located: true } : {}),
    arrive: l.arrive,
    ...(l.estimated ? { estimated: true } : {}),
    ...(l.off ? { off: l.off } : {}),
    ...(l.stopCode ? { stopCode: l.stopCode } : {}),
    ...(l.walkS != null ? { walkS: l.walkS } : {}),
    ...(l.rideS != null ? { rideS: l.rideS } : {}),
    alightCode: l.offCode ?? l.toCode ?? alightCode,
    ...(l.paid ? { paid: true as const } : {}),
    ...(l.route ? { route: l.route } : {}),
  };
}

export function sameBus(a: Plan | null | undefined, b: Plan | null | undefined): boolean {
  if (!a?.board || !b?.board || a.svc !== b.svc || (a.stopCode ?? a.stop) !== (b.stopCode ?? b.stop)) return false;
  if (a.change?.svc !== b.change?.svc || a.change?.stopCode !== b.change?.stopCode) return false;
  return Math.abs(Date.parse(a.board) - Date.parse(b.board)) <= SAME_BUS_MS;
}
