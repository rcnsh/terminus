const { setTimeout, clearTimeout, setImmediate } = globalThis;
const NEVER_CAME_MS = 15_000;

export async function unlessStuck(work) {
  let limit;
  const stuck = new Promise((r) => (limit = setTimeout(r, NEVER_CAME_MS, null)));
  try {
    return await Promise.race([work, stuck]);
  } finally {
    clearTimeout(limit);
  }
}

export function tellingRows(db, found) {
  const telling = (statement) => ({
    ...statement,
    bind: (...params) => telling(statement.bind(...params)),
    all: async () => {
      const rows = await statement.all();
      found();
      return rows;
    },
  });
  return { ...db, prepare: (sql) => telling(db.prepare(sql)) };
}

export const aMoment = () => new Promise((r) => setTimeout(r, 50));

export async function until(happened) {
  const end = performance.now() + NEVER_CAME_MS;
  while (!happened() && performance.now() < end) await new Promise((r) => setImmediate(r));
  return happened();
}

const stillComing = (here, due) => {
  const left = [...due];
  for (const label of here) {
    if (!left.includes(label)) return false;
    left.splice(left.indexOf(label), 1);
  }
  return left.length > 0;
};

export function heldInRounds() {
  const rounds = [];
  let due = [];
  let waiting = [];
  let limit = null;
  const release = () => {
    clearTimeout(limit);
    const now = waiting;
    waiting = [];
    due.shift();
    rounds.push(now.map((w) => w.label));
    for (const w of now) w.go();
  };
  const turn = (label) =>
    new Promise((go) => {
      waiting.push({ label, go });
      const here = waiting;
      const labels = here.map((w) => w.label);
      clearTimeout(limit);
      if (stillComing(labels, due[0] ?? [])) limit = setTimeout(release, NEVER_CAME_MS);
      else setImmediate(() => waiting === here && release());
    });
  const expect = (...expected) => {
    due = expected;
    rounds.length = 0;
  };
  return { rounds, turn, expect };
}
