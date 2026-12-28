import { store } from '../assets/ui.js';
import { accountNamed, isSameAccount } from './dom.js';

export const me = store(null);

let current = 0;
let checks = 0;
let checked = 0;
let unsure = null;
let isLive = false;
let isUnvouched = false;
let provisional = null;
const people = new Map();
const cleanups = [];

export const accountNow = () => current;
export const isAccountNow = (account) => account === current;
export const isConfirmed = () => isLive;
export const isUnsure = () => unsure !== null;
export const untilSure = () => unsure?.settled;
export const shownWho = () => me.get() ?? (accountNamed() && { accountTag: accountNamed() });

const isGrown = (was, who, isOnlyChange) => Boolean(who.email) && (was.email ? was.email === who.email : isOnlyChange);
const isSameOrGrown = (was, who, isOnlyChange) =>
  Boolean(was && who) && (was.accountTag && who.accountTag ? was.accountTag === who.accountTag : isGrown(was, who, isOnlyChange));
const isSamePerson = (account) => [...people].every(([at, who]) => at <= account || isSameOrGrown(people.get(account), who, false));
export const isStranger = (account) => !isAccountNow(account) && !isSamePerson(account);

export const movedOn = (details = {}) => Object.assign(new Error('the account changed'), details);

export function stillAsking() {
  const [account, check] = [current, checks];
  return () => account === current && check === checks;
}

export async function whileOn(account, asked) {
  const answer = await asked;
  if (!isAccountNow(account)) throw movedOn();
  return answer;
}

export function applyLate(account, apply) {
  if (!isStranger(account)) provisional = { account, retract: apply() };
}

export const noteDrawn = (owner) => void (isUnvouched ||= !owner && !isLive && !me.get()?.email);
export const isDrawnForAnother = (who) => (shownWho() ? !isSameAccount(shownWho(), who) : isUnvouched && Boolean(who.accountTag));

export function noteAccount(who) {
  people.set(current, who);
  me.set(who);
}

export function confirmAccount(who) {
  people.set(current, who);
  if (provisional && !isSamePerson(provisional.account)) provisional.retract();
  provisional = null;
  isLive = true;
  me.set(who);
}

export const onAccountDropped = (cleanup) => void cleanups.push(cleanup);

export function dropAccount() {
  const left = current++;
  isLive = isUnvouched = false;
  me.set(null);
  for (const cleanup of cleanups) cleanup(left);
}

export function startCheck({ isHeard, stamp }) {
  const number = ++checks;
  if (!unsure) {
    let settle;
    const settled = new Promise((done) => (settle = done));
    unsure = { since: stamp(), settled, settle };
  }
  return { number, isOnlyChange: isHeard && checked === number - 1 };
}

export function endCheck({ number, isOnlyChange }, who) {
  if (number !== checks) return null;
  const isSame = isSameOrGrown(shownWho(), who, isOnlyChange);
  const { since, settle } = unsure;
  checked = number;
  unsure = null;
  settle();
  if (!isSame) dropAccount();
  return { unseenSince: isSame && !isOnlyChange ? since : null };
}
