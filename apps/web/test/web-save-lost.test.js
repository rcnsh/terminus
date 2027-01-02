import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PROFILE, parseProfile, profileReply } from '../../api/src/timetable/profile.ts';
import { dropTimers, tick } from './_clock.mjs';
import { useLang, web } from './_web.mjs';
import { CAMPUS } from './_campus.mjs';

const P = await web('account/profile.js');
const A = await web('account/active-account.js');
useLang('en');

const realNow = Date.now;
let later = Date.parse('2026-08-27T01:00:00Z') - realNow();
Date.now = () => realNow() + later;
const TODAY = '2026-08-27';
const YESTERDAY = '2026-08-26';

const asKept = (doc) => {
  const { profile, error } = parseProfile(doc, () => true);
  assert.equal(error, undefined);
  profile.once = profile.once.filter((o) => o.date >= TODAY);
  return profile;
};
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const offline = () => {
  throw new TypeError('Failed to fetch');
};

const LOST = {
  'no reply': offline,
  'a save that timed out': () => {
    throw new DOMException('too slow', 'TimeoutError');
  },
  'a reply cut short': () =>
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode('{"home'));
          c.error(new TypeError('cut'));
        },
      }),
    ),
  'a 200 that is a sign-in page': () => new Response('<html>'),
  'a 200 with nothing in it': () => new Response(''),
  'a 500': () => json({ error: 'something broke' }, 500),
  'a 502 from a proxy': () => new Response('<html>', { status: 502 }),
  'a 503 with Retry-After': () => json({ error: 'accounts are down' }, 503, { 'retry-after': '30' }),
};
const REFUSED = {
  'a 400': [() => json({ error: 'bad clock' }, 400), 'Not saved. Bad clock.'],
  'a 413': [() => json({ error: 'too big' }, 413), 'Not saved. Too big.'],
  'a 429': [() => json({ error: 'slow down' }, 429, { 'retry-after': '30' }), 'Not saved. Slow down.'],
};
const WHY = {
  'a 500': 'Not saved. Something broke.',
  'a 502 from a proxy': "Not saved. Couldn't reach terminus. Try again in a moment.",
  'a 503 with Retry-After': 'Not saved. Accounts are down.',
};
const whyFor = (name) => WHY[name] ?? 'Not saved. Check your connection.';

async function until(done) {
  for (let i = 0; i < 300 && !done(); i++) await new Promise((ok) => setImmediate(ok));
  assert.ok(done(), 'waited too long');
}
const settled = async () => {
  for (let i = 0; i < 30; i++) await new Promise((ok) => setImmediate(ok));
};

async function withServer(body, doc = {}) {
  const realFetch = globalThis.fetch;
  const s = { doc: { ...structuredClone(DEFAULT_PROFILE), ...doc }, version: 1, asked: [], puts: [], answers: [], reads: [] };
  const reply = () => json(profileReply(s.doc), 200, { etag: `"${s.version}"` });
  s.elsewhere = (change) => {
    change(s.doc);
    s.version++;
  };
  s.take = (put) => {
    s.doc = asKept(put.body);
    s.version++;
  };
  globalThis.fetch = async (url, init = {}) => {
    assert.equal(url, '/api/me/profile');
    const method = init.method ?? 'GET';
    s.asked.push(method);
    if (method === 'GET') return (s.reads.shift() ?? reply)();
    const put = { body: JSON.parse(init.body), ifMatch: init.headers['if-match'] };
    s.puts.push(put);
    const answer = s.answers.shift();
    if (answer) return answer(put);
    if (put.ifMatch !== `"${s.version}"`) return json({ error: 'changed' }, 412);
    s.take(put);
    return reply();
  };
  s.made = (answer) => (put) => {
    s.take(put);
    return answer();
  };
  dropTimers();
  try {
    await P.loadProfile();
    s.asked.length = 0;
    P.toastText.set(null);
    const before = P.saves.get();
    s.saved = () => P.saves.get() > before && !P.toastText.get();
    await body(s);
  } finally {
    await settled();
    tick(60_000);
    later += 600_000;
    globalThis.fetch = realFetch;
  }
}
const longer = (p) => (p.homeWalkMin += 1);
const says = (text) => () => P.toastText.get()?.text === text;

const ANSWERED = Object.keys(LOST).filter((name) => !['no reply', 'a save that timed out'].includes(name));

for (const name of Object.keys(LOST)) {
  const reads = ANSWERED.includes(name);
  test(`${name}, sent while the browser said it was offline: ${reads ? 'an answer came, so one read' : 'nothing came, so no read'}`, (t) =>
    withServer(async (s) => {
      Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
      t.after(() => delete navigator.onLine);
      s.answers.push(s.made(LOST[name]));
      P.edit(longer);
      await until(reads ? s.saved : says('Not saved. Check your connection.'));
      await settled();
      assert.deepEqual(s.asked, reads ? ['PUT', 'GET'] : ['PUT']);
      assert.equal(P.profile.get().homeWalkMin, reads ? 6 : 5);
    }));
}

for (const [name, answer] of Object.entries(LOST)) {
  test(`${name}, and the server has the save: saved, after one read`, () =>
    withServer(async (s) => {
      s.answers.push(s.made(answer));
      P.edit(longer);
      await until(s.saved);
      await settled();
      assert.deepEqual(s.asked, ['PUT', 'GET']);
      assert.equal(P.profile.get().homeWalkMin, 6);
    }));

  test(`${name}, and it has not: "Not saved", the page holds the copy just read, and the next save starts from it`, () =>
    withServer(async (s) => {
      s.answers.push((put) => {
        s.elsewhere((p) => (p.walkPace = 'fast'));
        return answer(put);
      });
      P.edit(longer);
      await until(says(whyFor(name)));
      await settled();
      assert.deepEqual(s.asked, ['PUT', 'GET']);
      assert.deepEqual([P.profile.get().homeWalkMin, P.profile.get().walkPace], [5, 'fast'], 'what the other device changed shows');
      tick(4_000);
      later += 60_000;
      P.edit(longer);
      await until(() => s.doc.homeWalkMin === 6);
      assert.equal(s.puts[1].ifMatch, '"2"');
      assert.deepEqual(s.asked, ['PUT', 'GET', 'PUT']);
    }));

  for (const [how, read] of [
    ['has no reply', offline],
    ['is a 500', () => json({ error: 'the read broke' }, 500)],
    ['is empty', () => new Response('')],
  ])
    test(`${name}, and the read ${how}: "Not saved" with the save's own reason, and the page as it was`, () =>
      withServer(async (s) => {
        s.answers.push(answer);
        s.reads.push(read);
        P.edit(longer);
        await until(says(whyFor(name)));
        await settled();
        assert.deepEqual(s.asked, ['PUT', 'GET']);
        assert.equal(P.profile.get().homeWalkMin, 5);
      }));
}

for (const [name, [answer, why]] of Object.entries(REFUSED))
  test(`${name}: "Not saved" at once, with no read`, () =>
    withServer(async (s) => {
      s.answers.push(answer);
      P.edit(longer);
      await until(says(why));
      await settled();
      assert.deepEqual(s.asked, ['PUT']);
      assert.equal(P.profile.get().homeWalkMin, 5);
    }));

test('a 412, then a 502 with the save made: saved, not counted twice', () =>
  withServer(async (s) => {
    s.elsewhere((p) => (p.walkPace = 'fast'));
    s.answers.push(null, s.made(LOST['a 502 from a proxy']));
    P.edit(longer);
    await until(s.saved);
    await settled();
    assert.deepEqual(s.asked, ['PUT', 'GET', 'PUT', 'GET']);
    assert.deepEqual([s.doc.homeWalkMin, s.doc.walkPace], [6, 'fast']);
    assert.deepEqual([P.profile.get().homeWalkMin, P.profile.get().walkPace], [6, 'fast']);
  }));

test('a change made while the read is on its way is kept, and sent once after it', () =>
  withServer(async (s) => {
    let answerRead;
    s.answers.push(offline);
    s.reads.push(() => new Promise((ok) => (answerRead = () => ok(json(profileReply(s.doc), 200, { etag: '"1"' })))));
    P.edit(longer);
    await until(() => answerRead);
    P.edit((p) => (p.clock = '24'));
    await settled();
    assert.deepEqual(s.asked, ['PUT', 'GET']);
    answerRead();
    await until(() => s.doc.clock === '24');
    await settled();
    assert.deepEqual(s.asked, ['PUT', 'GET', 'PUT']);
    assert.deepEqual([P.profile.get().homeWalkMin, P.profile.get().clock], [5, '24']);
  }));

test("what setup saves behind a step is not sent again once a read shows it was made, and goes with the next save if it can't tell", async () => {
  await withServer(async (s) => {
    s.answers.push(s.made(offline));
    P.saveSoon((p) => (p.clock = '24'));
    await settled();
    await P.saveNow((p) => (p.seen = ['onboarding']));
    assert.deepEqual(s.asked, ['PUT', 'GET', 'PUT']);
    assert.equal(s.puts[1].ifMatch, '"2"');
    assert.deepEqual([s.doc.clock, s.doc.seen], ['24', ['onboarding']]);
  });
  await withServer(async (s) => {
    s.answers.push(offline);
    s.reads.push(offline);
    P.saveSoon((p) => (p.clock = '24'));
    await settled();
    assert.ok(says('Not saved. Check your connection.')());
    await P.saveNow((p) => (p.seen = ['onboarding']));
    assert.deepEqual(s.asked, ['PUT', 'GET', 'PUT']);
    assert.deepEqual([s.doc.clock, s.doc.seen], ['24', ['onboarding']]);
    assert.equal(P.toastText.get(), null);
  });
});

const homeIs = (stop) => (p) => (p.home = { stops: [stop], residence: null });
const homesIn = (s) => s.puts.map((put) => put.body.home?.stops[0] ?? null);

async function choosing(s, answers, during) {
  let fail;
  s.answers.push(() => new Promise((ok) => (fail = () => ok(answers[0]()))), ...answers.slice(1));
  P.saveSoon(homeIs('KR-MRT'));
  await until(() => fail);
  during();
  fail();
  await settled();
}

test('a press before the save fails sends what setup chose once more; the next failure waits for the next press', () =>
  withServer(async (s) => {
    await choosing(s, [LOST['a 500'], LOST['a 500'], LOST['a 500']], () => (P.sendKept(), P.sendKept()));
    assert.deepEqual(homesIn(s), ['KR-MRT', 'KR-MRT']);
    assert.equal(P.profile.get().home.stops[0], 'KR-MRT');
    P.sendKept();
    await settled();
    assert.equal(s.puts.length, 3, 'a press that starts the save is not one made during it');
    P.sendKept();
    await settled();
    assert.equal(s.puts.length, 4);
    assert.equal(s.doc.home.stops[0], 'KR-MRT');
  }));

test('a newer stop is sent when the first fails', () =>
  withServer(async (s) => {
    await choosing(s, [LOST['a 500']], () => P.saveSoon(homeIs('PGP')));
    assert.deepEqual(homesIn(s), ['KR-MRT', 'PGP']);
    assert.equal(s.doc.home.stops[0], 'PGP');
  }));

test('a home still being saved as setup ends goes once more with the end of setup, which hears if that fails', () =>
  withServer(async (s) => {
    let end;
    await choosing(s, [LOST['a 500'], LOST['a 500']], () => (end = P.saveNow((p) => (p.seen = ['onboarding'])).catch((err) => err.status)));
    assert.deepEqual([homesIn(s), s.puts[1].body.seen], [['KR-MRT', 'KR-MRT'], ['onboarding']]);
    assert.equal(await end, 500);
    P.sendKept();
    await settled();
  }));

test('a server that asked for a pause is not asked again by a press until the pause is over', () =>
  withServer(async (s) => {
    await choosing(s, [REFUSED['a 429'][0]], () => P.sendKept());
    assert.deepEqual([homesIn(s), P.profile.get().home.stops[0]], [['KR-MRT'], 'KR-MRT']);
    later += 31_000;
    P.sendKept();
    await settled();
    assert.equal(s.doc.home.stops[0], 'KR-MRT');
  }));

test('what the server will not take is said, and a press does not repeat it', () =>
  withServer(async (s) => {
    await choosing(s, [REFUSED['a 400'][0]], () => P.sendKept());
    assert.deepEqual([homesIn(s), P.profile.get().home], [['KR-MRT'], null]);
    assert.ok(says('Not saved. Bad clock.')());
  }));

test('another setting that fails beside a home that waits is said, and stays said when the home is saved', () =>
  withServer(async (s) => {
    await choosing(s, [LOST['a 500'], LOST['a 500']], () => {});
    assert.ok(says('Not saved. Something broke.')());
    P.toastText.set(null);
    P.edit((p) => (p.pace = 'fast'));
    await settled();
    assert.deepEqual([homesIn(s), s.puts[1].body.pace], [['KR-MRT', 'KR-MRT'], 'fast']);
    assert.deepEqual([P.profile.get().home.stops[0], P.profile.get().pace], ['KR-MRT', s.doc.pace]);
    assert.ok(says('Not saved. Something broke.')());
    P.sendKept();
    await settled();
    assert.equal(s.doc.home.stops[0], 'KR-MRT');
    assert.ok(says('Not saved. Something broke.')(), 'the pace is still lost');
    P.toastText.set(null);
  }));

const CLASSES = [
  { day: 3, arriveByMin: 600, endMin: 660, to: 'UTOWN', label: 'GEA1000  @\u00a0UTown ', venue: ' ERC  ALR ' },
  { day: 1, arriveByMin: 540, endMin: 600, to: 'COM3', label: 'CS2030', venue: '' },
];
const ONE_OFF = (date) => ({ date, arriveByMin: 700, to: 'KV', label: 'Gym' });

test('a profile the server tidied and sorted, with a trip of yesterday it dropped, still holds what was sent', () =>
  withServer(
    async (s) => {
      s.answers.push(s.made(offline));
      P.edit((p) => {
        p.homeWalkMin += 1;
        p.manual = CLASSES;
      });
      await until(s.saved);
      assert.deepEqual(
        s.doc.manual.map((c) => [c.day, c.label, c.venue]),
        [
          [1, 'CS2030', ''],
          [3, 'GEA1000 @ UTown', 'ERC ALR'],
        ],
      );
      assert.deepEqual(
        P.profile.get().once.map((o) => o.date),
        [TODAY],
      );
    },
    { once: [ONE_OFF(YESTERDAY), ONE_OFF(TODAY)] },
  ));

for (const [name, sent, kept] of [
  ['stops chosen by hand that the server names a residence for', { stops: ['KV'], residence: null }, 'KENT-VALE'],
  ['a residence picked among those that share its stops', { stops: ['UTOWN'], residence: 'TEMBUSU' }, 'TEMBUSU'],
  ['stops chosen by hand that are no residence’s', { stops: ['KR-MRT'], residence: null }, null],
]) {
  test(`a lost save of ${name}, which the server has: saved`, async (t) => {
    P.campus.set(CAMPUS);
    t.after(() => P.campus.set(null));
    await withServer(
      async (s) => {
        s.answers.push(s.made(offline));
        P.edit((p) => (p.home = sent));
        await until(s.saved);
        assert.deepEqual(s.asked, ['PUT', 'GET']);
        assert.deepEqual(P.profile.get().home, { stops: sent.stops, residence: kept });
      },
      { home: { stops: ['UTOWN'], residence: 'UTR' } },
    );
  });
}

test('a lost save of another residence with the same stops, which the server has not: "Not saved"', async (t) => {
  P.campus.set(CAMPUS);
  t.after(() => P.campus.set(null));
  await withServer(
    async (s) => {
      s.answers.push(offline);
      P.edit((p) => (p.home = { stops: ['UTOWN'], residence: 'TEMBUSU' }));
      await until(says('Not saved. Check your connection.'));
      assert.deepEqual(P.profile.get().home, { stops: ['UTOWN'], residence: 'UTR' });
    },
    { home: { stops: ['UTOWN'], residence: 'UTR' } },
  );
});

test('names are compared as the server tidies them, to whole characters', () => {
  const tram = '\u{1f68b}';
  const long = 'x'.repeat(39);
  const place = (label) => ({ places: [{ key: 'a', label, to: 'COM3' }] });
  const lesson = (venue, label = 'Lab') => ({ manual: [{ day: 1, arriveByMin: 600, to: 'COM3', label, venue }] });
  const same = [
    [lesson(long + tram), lesson(long)],
    [lesson(`${long.slice(1)}${tram}Y`), lesson(long.slice(1) + tram)],
    [lesson('LT1', `Lab${tram[0]}  2`), lesson('LT1', 'Lab 2')],
    [place(` Hall${tram[1]} 4`), place('Hall 4')],
    [place('A\u0007B'), place('A B')],
    [place('A\u0085B'), place('A\u0085B')],
  ];
  for (const [sent, doc] of same) {
    assert.equal(P.holds(doc, sent, TODAY), true, JSON.stringify(sent));
    const saved = parseProfile({ ...structuredClone(DEFAULT_PROFILE), ...sent }, () => true).profile;
    assert.deepEqual({ [Object.keys(doc)[0]]: saved[Object.keys(doc)[0]] }, doc, 'as the server keeps it');
  }
  assert.equal(P.holds(lesson(long), lesson(`${long.slice(1)}${tram}`), TODAY), false);
  assert.equal(P.holds(place('A B'), place('A\u0085B'), TODAY), false);
});

test('what counts as held: rows in any order, each as many times; everything else as sent, in order', () => {
  const sent = { ...structuredClone(DEFAULT_PROFILE), manual: CLASSES, pinnedStops: ['COM3', 'UTOWN'], limits: { places: 12 } };
  const held = asKept(sent);
  const but = (change) => {
    const doc = structuredClone(held);
    change(doc);
    return P.holds(doc, sent, TODAY);
  };
  assert.equal(
    but(() => {}),
    true,
  );
  assert.equal(
    but((d) => (d.limits = { places: 99 })),
    true,
  );
  assert.equal(
    but((d) => (d.home = { stops: ['PGP'] })),
    false,
  );
  assert.equal(
    but((d) => d.pinnedStops.reverse()),
    false,
  );
  assert.equal(
    but((d) => d.manual.pop()),
    false,
  );
  assert.equal(
    but((d) => d.manual.push(d.manual[0])),
    false,
  );
  assert.equal(
    but((d) => (d.homeWalkMin = 6)),
    false,
  );
  assert.equal(
    but((d) => (d.once = [ONE_OFF(TODAY)])),
    false,
  );
  assert.equal(
    but((d) => (d.once = [ONE_OFF(YESTERDAY)])),
    true,
  );
});

test('the account changes while a save is on its way: its late answer is not the new account’s profile', () =>
  withServer(async (s) => {
    let land;
    s.answers.push(() => new Promise((ok) => (land = ok)));
    P.edit(longer);
    await until(() => s.puts.length === 1);
    A.dropAccount();
    assert.equal(P.profile.get(), null);
    land(json(profileReply(s.doc), 200, { etag: '"9"' }));
    await settled();
    assert.equal(P.profile.get(), null);
    s.doc.homeWalkMin = 12;
    await P.loadProfile();
    P.edit(longer);
    await until(s.saved);
    assert.deepEqual([s.puts.at(-1).ifMatch, P.profile.get().homeWalkMin], ['"1"', 13]);
  }));

test('the account changes with an edit not yet sent: it is never sent as the new account’s, and that is said', () =>
  withServer(async (s) => {
    P.edit(longer, { run: true });
    A.dropAccount();
    assert.equal(P.toastText.get()?.text, 'Not saved. Check your connection.');
    await P.loadProfile();
    tick(5_000);
    await settled();
    assert.deepEqual(s.puts, []);
    assert.equal(P.profile.get().homeWalkMin, DEFAULT_PROFILE.homeWalkMin);
  }));

for (const [name, answer, words] of [
  ['fails', offline, 'Not saved. Check your connection.'],
  ['is refused', REFUSED['a 400'][0], 'Not saved. Bad clock.'],
  ['is lost on the way back', null, null],
  ['is taken', () => json(profileReply(DEFAULT_PROFILE)), null],
])
  test(`the account is forgotten while a save is on its way, and the save ${name}: ${words ? 'that is said' : 'nothing is said'}`, () =>
    withServer(async (s) => {
      let land;
      s.answers.push(
        (put) =>
          new Promise(
            (ok, fail) =>
              (land = () =>
                Promise.resolve(put)
                  .then(answer ?? s.made(offline))
                  .then(ok, fail)),
          ),
      );
      P.edit(longer);
      await until(() => s.puts.length === 1);
      A.dropAccount();
      assert.equal(P.toastText.get(), null);
      land();
      await settled();
      assert.equal(P.toastText.get()?.text ?? null, words);
      assert.equal(P.profile.get(), null);
    }));

test('a change made while the page asks who is signed in waits: sent for the same person, never for another', () =>
  withServer(async (s) => {
    const [first, second] = ['first', 'second'].map((accountTag) => ({ accountTag }));
    A.confirmAccount(first);
    const check = () => A.startCheck({ isHeard: true, stamp: () => 1 });
    const same = check();
    P.edit(longer);
    await settled();
    assert.deepEqual(s.asked, []);
    A.endCheck(same, first);
    await until(s.saved);
    assert.equal(s.puts.length, 1);
    const other = check();
    P.edit(longer);
    const waiting = P.saveNow((p) => (p.homeWalkMin += 1));
    await settled();
    A.endCheck(other, second);
    assert.equal(P.toastText.get()?.error, true);
    A.confirmAccount(second);
    await assert.rejects(waiting, { isMoved: true });
    await settled();
    assert.deepEqual([s.puts.length, P.toastText.get()], [1, null]);
  }));

test('in Settings, a residence picked again after a new walk carries the home only while it is not saved', () =>
  withServer(async (s) => {
    P.campus.set(CAMPUS);
    const r = CAMPUS.residences.find((x) => x.code === 'PGP');
    s.answers.push(() => json({ error: 'bad home' }, 400));
    P.edit(P.livesIn(r));
    P.edit((x) => (x.homeWalkMin = 9));
    P.edit(P.livesIn(r));
    await until(() => s.saved() || s.puts.length > 1);
    await settled();
    assert.deepEqual([s.doc.home?.residence, s.doc.homeWalkMin], ['PGP', r.walkMin], 'the second tap still saves the home');
    P.edit((x) => (x.homeWalkMin = 9));
    await settled();
    s.elsewhere((doc) => (doc.home = { stops: ['COM3'], residence: null }));
    P.edit(P.livesIn(r));
    await settled();
    assert.deepEqual([s.doc.home.stops, s.doc.homeWalkMin], [['COM3'], r.walkMin]);
  }));

test('a residence picked again while its new walk goes over another device’s home leaves that home', () =>
  withServer(async (s) => {
    P.campus.set(CAMPUS);
    const r = CAMPUS.residences.find((x) => x.code === 'PGP');
    P.edit(P.livesIn(r));
    await settled();
    s.elsewhere((doc) => (doc.home = { stops: ['COM3'], residence: null }));
    s.answers.push(
      () => json({ error: 'changed' }, 412),
      (put) => {
        P.edit(P.livesIn(r));
        return s.made(() => json(profileReply(s.doc), 200, { etag: `"${s.version}"` }))(put);
      },
    );
    P.edit((x) => (x.homeWalkMin = 9));
    await settled();
    assert.deepEqual(
      s.puts.slice(-2).map(({ body }) => [body.home.stops, body.homeWalkMin]),
      [
        [['COM3'], 9],
        [['COM3'], r.walkMin],
      ],
    );
  }));

test('an edit that changes nothing sends the run that waits, at once and once', () =>
  withServer(async (s) => {
    P.edit((x) => (x.homeWalkMin = 9), { run: true });
    await settled();
    assert.equal(s.puts.length, 0, 'the run waits for more');
    P.edit((x) => (x.homeWalkMin = 9));
    await settled();
    assert.deepEqual(
      s.puts.map((put) => put.body.homeWalkMin),
      [9],
    );
    P.edit((x) => (x.homeWalkMin = 9));
    await settled();
    assert.equal(s.puts.length, 1);
  }));
