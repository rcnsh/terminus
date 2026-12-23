const CRASHES_IN_A_ROW = 3;
const VISITS_WITHOUT_IT = 3;
const RETAKES_PER_RUN = 3;
const FEWEST_RETAKES = 10;

const nameOf = ({ id, profile, temp }) => [id, profile, temp].filter(Boolean).join(' ');

export class StopTaking extends Error {}

export async function takeRuns({
  runs,
  visit,
  canary,
  mostRetakes = Math.max(FEWEST_RETAKES, RETAKES_PER_RUN * runs),
  say = console.log,
  kept = [],
  save = () => {},
}) {
  const paths = new Map(
    kept.map((part) => [
      nameOf(part),
      { ...part, taken: part.taken.slice(0, runs), why: null, stalled: 0, stalledVisits: 0, retakenBefore: part.retaken },
    ]),
  );
  const missed = new Map();
  const crashes = new Map();
  let [retried, stalledVisits] = [Math.max(0, ...kept.map((part) => part.retried)), 0];
  let why = null;
  const short = () => [...paths.values()].filter((path) => !path.why && path.taken.length < runs);
  const missing = () => (paths.size ? Math.max(...short().map((path) => runs - path.taken.length)) : runs);
  const partsNow = () =>
    [...paths.values()].map(({ stalled, stalledVisits: missedByAll, retakenBefore = 0, ...path }) => ({
      ...path,
      why: path.why ?? (path.taken.length < runs ? why : null),
      retaken: retakenBefore + stalled + missedByAll,
      retried,
    }));

  while (!why && (!paths.size || short().length)) {
    try {
      await canary.calm();
    } catch (err) {
      why = err.message;
      break;
    }
    const from = canary.now();
    let items = [];
    try {
      items = await visit(missing());
      crashes.clear();
      if (!items.length) why = 'nothing was measured';
    } catch (err) {
      if (err instanceof StopTaking) throw err;
      if (await canary.stalledIn({ from: Math.min(from, canary.now()), to: canary.now() })) {
        say(`again after a stall: ${err.message}`);
        for (const path of short()) path.stalledVisits++;
        if (++stalledVisits > mostRetakes)
          why = `local connections stalled in ${stalledVisits} runs${canary.why?.() ?? ''}, the last ending: ${err.message}`;
      } else {
        crashes.set(err.failedPath, (crashes.get(err.failedPath) ?? 0) + 1);
        if (crashes.get(err.failedPath) >= CRASHES_IN_A_ROW) {
          why = err.message || 'a visit failed and gave no reason';
        } else {
          retried++;
          say(`again: ${err.message}`);
        }
      }
      if (paths.size) save(partsNow());
      continue;
    }
    const measured = new Set(items.map(nameOf));
    for (const [name, path] of paths) {
      missed.set(name, measured.has(name) ? 0 : (missed.get(name) ?? 0) + 1);
      if (!path.why && path.taken.length < runs && missed.get(name) >= VISITS_WITHOUT_IT)
        path.why = `no run measured it ${missed.get(name)} times in a row`;
    }
    for (const item of items) {
      const name = nameOf(item);
      if (!paths.has(name)) paths.set(name, { ...item, taken: [], stalled: 0, stalledVisits });
      const path = paths.get(name);
      path.why ??= item.why;
      if (path.why || path.taken.length === runs) continue;
      const spans = item.spans ?? [item];
      const stalls = await Promise.all(spans.map((span) => canary.stalledIn(span)));
      if (!stalls.includes(true)) path.taken.push(item);
      else if (++path.stalled > mostRetakes) path.why = `local connections stalled in ${path.stalled} runs${canary.why?.() ?? ''}`;
    }
    save(partsNow());
  }
  return { parts: partsNow(), why: paths.size ? null : why };
}

export function wholePaths(parts, runs) {
  const paths = new Map();
  for (const part of parts) {
    const path = paths.get(nameOf(part));
    if (!path) {
      paths.set(nameOf(part), { ...part });
      continue;
    }
    path.taken = [...path.taken, ...part.taken];
    path.why ??= part.why;
    path.retaken += part.retaken;
    path.retried += part.retried;
  }
  const isWhole = (path) => path.taken.length === runs;
  return {
    whole: [...paths.values()].filter(isWhole),
    lost: [...paths.values()]
      .filter((path) => !isWhole(path))
      .map((path) => `${nameOf(path)}: ${path.taken.length} of ${runs} runs${path.why ? `, ${path.why}` : ''}`),
  };
}
