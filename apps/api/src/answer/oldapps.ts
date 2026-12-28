import type { MeAnswer } from '../types.ts';
import type { Card } from './card.ts';
import { clientFrom, versionBelow } from '../accounts/accounts.ts';

const READS_WAITING_WITHOUT_LEAVE = '3.13.0';

type Shown = MeAnswer & { card: Card };

export function forOldApps<T extends Shown>(req: Request, a: T): T {
  const { client } = clientFrom(req);
  if (!client || !versionBelow(client.slice(client.indexOf('/') + 1), READS_WAITING_WITHOUT_LEAVE)) return a;
  if (a.leave || a.card.phase !== 'waiting' || !a.card.leaveBy || !a.bus?.board) return a;
  return { ...a, leave: { ...a.bus, at: a.asOf } };
}
