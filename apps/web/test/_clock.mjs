const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
const LONGEST_MS = 2 ** 31 - 1;
let now = 0;
let held = [];

globalThis.setTimeout = (f, ms = 0, ...args) => {
  if (!(ms > 0) || ms > LONGEST_MS) return real.setTimeout(f, 0, ...args);
  const timer = { ms, at: now + ms, run: () => f(...args) };
  held.push(timer);
  return timer;
};
globalThis.clearTimeout = (timer) => {
  if (held.includes(timer)) held = held.filter((x) => x !== timer);
  else real.clearTimeout(timer);
};

const turns = async (n) => {
  for (let i = 0; i < n; i++) await new Promise((done) => real.setTimeout(done, 0));
};
const runNext = (end) => {
  const [next] = held.filter((x) => x.at <= end).sort((a, b) => a.at - b.at);
  if (!next) return false;
  now = next.at;
  clearTimeout(next);
  next.run();
  return true;
};

export const elapsed = () => now;
export const dropTimers = () => void (held = []);
export const timersOf = (match) => held.filter((x) => match(x.ms));

export function tick(ms) {
  const end = now + ms;
  while (runNext(end));
  now = end;
}

export async function pass(ms) {
  const end = now + ms;
  await turns(5);
  while (runNext(end)) await turns(5);
  now = end;
  await turns(20);
}

export async function runTimers(match) {
  const due = timersOf(match);
  for (const timer of due) {
    clearTimeout(timer);
    timer.run();
  }
  await turns(20);
  return due.length;
}
