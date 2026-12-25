import test from 'node:test';
import assert from 'node:assert/strict';
import { NINE, minutes, setNow } from './_app.mjs';
import { pass } from './_clock.mjs';
import {
  KEYS,
  ORIGIN,
  applyPress,
  buttons,
  cardOf,
  listOf,
  off,
  press,
  refreshed,
  remove,
  reopen,
  rows,
  said,
  sgt,
  undo,
  world,
} from './_world.mjs';

const WALKS = Number(process.env.WALKS ?? 4);
const FROM = Number(process.env.FROM ?? 1);
const STEPS = 22;
const DAY_MS = 86_400_000;
const SGT_MS = 8 * 3_600_000;

function randomFrom(seed) {
  let a = seed * 2_654_435_761;
  return (n) => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) % n;
  };
}

async function walk(seed, { clocks, days, accounts }) {
  const random = randomFrom(seed);
  setNow(NINE);
  const W = world();
  const log = [];
  const presses = [];
  let visit = 0;
  let hasRows = false;
  const seen = new Set();
  let hasLostDay = false;
  const today = () => sgt(W.serverNow());
  const isOfNow = (p) => p.who === W.who && p.date === today();
  const isMine = (p) => isOfNow(p) && p.visit === visit;
  let lastAnswered = null;
  let answeredWith = 0;
  const reached = () => presses.filter((p) => p.fate === 'taken' || p.isReached).length;
  const mark = () => `${W.who[0]}-${today()}`;
  const marked = (body) =>
    JSON.parse(
      JSON.stringify(body).replaceAll(/GEA1000|CS2030|Home(?=, from)|No more classes today/g, (x) => `${x} ${mark()} v${reached()}`),
    );
  const markOf = (selector) => /\b[AB]-\d{4}-\d\d-\d\d/.exec(document.querySelector(selector)?.textContent ?? '')?.[0] ?? null;
  const isListOld = () => rows().length > 0 && markOf('#tab-now .today-list') !== mark();
  const pressesShownBy = () =>
    Number(/ v(\d+)/.exec(document.querySelector('#tab-now .app-card .widget:not(.offline-plan)')?.textContent ?? '')?.[1] ?? Infinity);
  const isCardOld = () => ![null, mark()].includes(markOf('#tab-now .app-card'));
  const knowsDay = () => sgt(W.page.dom.serverNow()) === today();
  const stateOf = (counts) => {
    const state = off();
    for (const p of presses) if (isOfNow(p) && counts(p)) applyPress(state, p);
    return state;
  };
  const taken = () => stateOf((p) => p.fate === 'taken' || p.isReached);
  const wished = () => stateOf((p) => p.fate !== 'failed');
  const fail = (kind, what) => assert.fail(`${kind}, walk ${seed}: ${what}\n${log.join('\n')}`);

  W.snapshot = (path) => marked(path === '/api/me/day' ? listOf(taken(), today()) : cardOf(taken(), W.serverNow()));
  W.onSignal = (one) => {
    const p = { ...one.body, one, who: W.who, visit, date: today(), fate: 'sent', willFail: random(4) === 0 };
    const isNext = presses.every((x) => x.fate !== 'sent' || x.isReached || x.willFail);
    p.isReached = !p.willFail && random(2) === 1 && isNext;
    presses.push(p);
  };

  const keepsRows = async () => {
    const kept = await W.caches.match(`${ORIGIN}/api/me/day?lang=en`);
    if (!kept) return false;
    const { date, items } = await kept.json();
    const skew = Date.parse(kept.headers.get('date')) - Number(kept.headers.get('x-terminus-cached'));
    return date === today() && sgt(Date.now() + skew) === date && items.length > 0;
  };
  const check = (what) => {
    log.push(`${Date.now() - NINE} ${what}`);
    setNow(Date.now() + 25);
    hasRows ||= rows().length > 0;
    if (knowsDay() && !isCardOld() && pressesShownBy() < answeredWith)
      fail('a card from before the answer to a press', `${pressesShownBy()} presses of ${answeredWith}`);
    if (!hasRows || hasLostDay || isListOld() || !knowsDay()) return;
    const isOff = wished();
    const shown = rows();
    for (const k of shown) seen.add(k);
    const isDayPressed = presses.some((p) => isMine(p) && (p.kind === 'away' || p.kind === 'back'));
    const unsure = presses.filter((p) => isMine(p) && p.wasCut && isDayPressed).map((p) => p.trip);
    assert.deepEqual(
      shown.filter((k) => !unsure.includes(k)),
      KEYS.filter((k) => !isOff.has(k) && !unsure.includes(k) && seen.has(k)),
      `walk ${seed}\n${log.join('\n')}`,
    );
  };

  const answerOld = async (p) => {
    const before = { said: said(), rows: String(rows()), isOld: isListOld() };
    p.fate = p.fate === 'sent' ? (p.willFail ? 'failed' : 'taken') : p.fate;
    await (p.willFail ? p.one.fails() : p.one.reply({ ...cardOf(off(['x', 'skipped']), W.serverNow()), label: `OLD ${p.who}` }));
    if (!hasLostDay && knowsDay() && said() !== before.said && /Couldn't/.test(said())) fail('said of an earlier day or account', said());
    if (p.who !== W.who && document.body.textContent.includes(`OLD ${p.who}`)) fail('another account’s card', p.who);
    if (!hasLostDay && !before.isOld && !isListOld() && String(rows()) !== before.rows)
      fail('moved the rows', `${before.rows} to ${rows()}`);
  };

  const checkSaid = (p, before) => {
    const isNew = said() !== before && /Couldn't/.test(said());
    const isStill = said() === before && /Couldn't/.test(said());
    if (isNew) for (const x of presses) x.isTold = true;
    if (p.kind === 'away' || p.kind === 'back') {
      p.isDayOffSaid = p.kind === 'away' && (isNew || isStill);
      const isLast = presses.slice(presses.indexOf(p) + 1).every((x) => x.fate === 'failed');
      const isAsAsked = p.kind === 'away' && wished().size === KEYS.length;
      if (isLast && !isAsAsked && !isNew && !isStill) fail('silent', `${p.kind} failed`);
      return;
    }
    const same = presses.filter((x) => x.trip === p.trip && (x.kind === 'skipped' || x.kind === 'reset'));
    const newest = same.at(-1);
    const later = same.slice(same.indexOf(p) + 1).filter((x) => x.fate !== 'failed');
    const isSaidAgain = presses.slice(presses.indexOf(newest)).findLast((x) => x.kind === 'away' || x.kind === 'back')?.isDayOffSaid;
    if (isNew && !isSaidAgain && later.some((x) => x.kind !== p.kind)) fail('said of a press since undone', `${p.kind} ${p.trip}`);
    if (isNew && p.kind === 'skipped' && wished().has(p.trip)) fail('said of a class that is off', p.trip);
    const hasDayPress = presses.slice(presses.indexOf(newest)).some((x) => x.kind === 'away' || x.kind === 'back');
    const isUnmet = (newest.kind === 'skipped') !== wished().has(p.trip);
    if (isUnmet && !isStill && !hasDayPress && !newest.isTold && same.every((x) => x.fate !== 'sent'))
      fail('silent', `${newest.kind} ${p.trip}`);
  };

  const answer = async (p) => {
    hasLostDay ||= isMine(p) && !knowsDay();
    if (!isMine(p) || !knowsDay() || hasLostDay) return answerOld(p);
    if (p.willFail) {
      const before = said();
      p.fate = 'failed';
      await p.one.fails();
      return checkSaid(p, before);
    }
    for (const x of presses.slice(0, presses.indexOf(p) + 1)) if (!x.willFail && x.fate === 'sent') x.isReached = true;
    p.fate = 'taken';
    if (presses.indexOf(p) > presses.indexOf(lastAnswered)) {
      lastAnswered = p;
      answeredWith = reached();
    }
    await p.one.reply(marked(cardOf(taken(), W.serverNow())));
  };

  const settleAll = async (isAnswered) => {
    for (let i = 0; i < 12; i++)
      for (const x of W.net.filter((y) => !y.done))
        if (x.path === '/api/me/signal') await answer(presses.find((p) => p.one === x));
        else await (isAnswered && x.snap ? x.reply(x.snap) : x.fails());
  };
  const endPending = () => {
    for (const p of presses) if (p.fate === 'sent') p.fate = p.willFail ? 'failed' : 'taken';
  };

  const sendsNothing = async (what, act) => {
    const sent = presses.length;
    await act();
    if (presses.length > sent) fail('a press on yesterday’s list or card was sent', what);
    log.push(`${what}, on yesterday’s`);
  };
  const press1 = async () => {
    const shown = rows();
    if (!shown.length || !knowsDay()) return;
    const key = shown[random(shown.length)];
    if (isListOld()) return sendsNothing(`× ${key}`, () => remove(key));
    await remove(key);
    check(`× ${key}`);
  };
  const pressUndo = async () => {
    if (!document.querySelector('.undo-today') || !knowsDay()) return;
    if (markOf('#tab-now .today-list')?.endsWith(today()) === false) return sendsNothing('Undo on the row', undo);
    if (isListOld()) return;
    await undo();
    check('Undo on the row');
  };
  const pressCard = async () => {
    const offered = buttons().filter((x) => /Not going|Not on campus|Back on campus|^Undo /.test(x.textContent));
    if (!offered.length || !knowsDay()) return;
    const label = offered[random(offered.length)].textContent;
    if (isCardOld()) return sendsNothing(`card: ${label}`, () => press(label));
    if (isListOld()) return;
    await press(label);
    check(`card: ${label}`);
  };
  const answerOne = async () => {
    const sent = presses.filter((p) => !p.one.done);
    if (!sent.length) return;
    const p = sent[random(sent.length)];
    await answer(p);
    check(`${p.kind} ${p.trip}: ${p.fate}`);
  };
  const landOne = async () => {
    const asked = [...W.waiting('/api/me/day'), ...W.waiting('/api/me/next')];
    if (!asked.length) return;
    const one = asked[random(asked.length)];
    if (random(2)) one.snap = W.snapshot(one.path);
    const isAnswered = random(4) > 0;
    await (isAnswered ? one.reply(one.snap) : one.fails());
    check(`${one.path} asked ${one.at - NINE} ${isAnswered ? 'lands' : 'fails'}`);
  };
  const askAgain = async () => {
    await refreshed();
    check('asks again');
  };
  const wait = async () => {
    const ms = [300, 4_500, 31_000][random(3)];
    await pass(ms);
    check(`waits ${ms}`);
  };
  const shutAndOpen = async () => {
    if (random(3)) return;
    hasRows = await keepsRows();
    await reopen(W, { wide: random(2) === 1 });
    check('reopened');
    for (const p of presses) p.wasCut ||= p.fate === 'sent';
    endPending();
    for (const x of W.net.filter((y) => !y.done)) if (x.snap) x.snap = W.snapshot(x.path);
    await settleAll(true);
    hasRows = wished().size < KEYS.length;
    check('and its first list');
  };
  const moveClock = async () => {
    const by = [-3_600_000, -120_000, -5_000, 5_000, 120_000, 3_600_000][random(6)];
    setNow(Date.now() + by);
    W.skew -= by;
    check(`clock ${by / 1_000} s`);
  };
  const nextDay = async () => {
    endPending();
    hasLostDay = false;
    answeredWith = 0;
    seen.clear();
    const midnight = (Math.floor((W.serverNow() + SGT_MS) / DAY_MS) + 1) * DAY_MS - SGT_MS;
    setNow(midnight + minutes(1) - W.skew);
    hasRows = false;
    check('next day');
  };
  const nextAccount = async () => {
    endPending();
    visit++;
    hasLostDay = false;
    hasRows = false;
    answeredWith = 0;
    seen.clear();
    await W.changesAccount(W.who === 'A@u.nus.edu' ? 'B@u.nus.edu' : 'A@u.nus.edu');
    assert.deepEqual(await W.pressedFiles(), [], `walk ${seed}: presses kept after the account changed\n${log.join('\n')}`);
    check('account');
  };

  const moves = [press1, press1, pressUndo, pressCard, answerOne, answerOne, landOne, landOne, askAgain, wait, shutAndOpen];
  if (clocks) moves.push(moveClock, moveClock);
  const jumps = [...(days ? [nextDay] : []), ...(accounts ? [nextAccount] : [])];
  await W.open({ wide: random(2) === 1 });
  check('open');
  for (let step = 0; step < STEPS; step++) {
    if (jumps.length && random(9) === 0) await jumps[random(jumps.length)]();
    else await moves[random(moves.length)]();
  }
  await settleAll(random(2) === 1);
  check('all answered');
  hasRows = await keepsRows();
  W.offline = true;
  await reopen(W);
  check('reopened offline');
  const other = W.who[0] === 'A' ? 'B' : 'A';
  if (document.body.textContent.includes(`${other}-2026`)) fail('another account’s list', other);
}

const KINDS = [
  ['presses, replies, lists and reopening', {}],
  ['and the clock put forward and back', { clocks: true }],
  ['and midnights and other accounts', { days: true, accounts: true }],
  ['all of them', { clocks: true, days: true, accounts: true }],
];
for (const [what, options] of KINDS)
  test(`${WALKS} walks of ${what}: the list is always as last pressed, and a failure is said when it shows`, async () => {
    const failed = [];
    for (let seed = FROM; seed < FROM + WALKS; seed++) await walk(seed, options).catch((err) => failed.push(err));
    if (failed.length) console.log(`${failed.length} of ${WALKS} failed`);
    if (failed.length) throw failed.sort((a, b) => a.message.length - b.message.length)[0];
  });
