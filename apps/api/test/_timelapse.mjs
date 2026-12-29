import { FROZEN_NOW } from './_stubs.mjs';
import { serviceDate } from '../src/map/timelapse.ts';
import { pointAlong } from '../src/map/buses.ts';
import { shapeFor } from '../src/map/campus.ts';
import { inService } from '../src/answer/hours.ts';
import { GRAPH } from '../src/answer/graph.ts';

export const sgt = (date, hhmm) => Date.parse(`${date}T${hhmm}:00+08:00`);
export const DATE = serviceDate(FROZEN_NOW);
export const RUNNING = Object.keys(GRAPH.routes)
  .filter((svc) => inService(GRAPH, svc, FROZEN_NOW))
  .sort();

export function busOn(svc, m, plate = `PX${svc}1`) {
  const p = pointAlong(shapeFor(svc, GRAPH.routes[svc]), m);
  return { vehplate: plate, lat: p.lat, lng: p.lon, speed: 25, direction: p.bearing ?? 0, loadInfo: { capacity: 88, ridership: 20 } };
}

export async function runUntil(h, until, before = async () => {}) {
  for (;;) {
    const due = [...h.ns.alarms.values()];
    const next = Math.min(...due);
    if (!due.length || next > until) break;
    Date.now = () => next;
    await before(next);
    await h.ns.fireDue(next);
  }
  Date.now = () => until;
}

export const start = (h, date = DATE) =>
  h.ns.get(h.ns.idFromName(date)).fetch(`https://timelapse.internal/start?date=${date}`, { method: 'POST' });

export const recorded = (h, date = DATE) => {
  const recorder = h.ns.instances.get(date);
  return { state: recorder.read('meta')?.state ?? 'idle', samples: recorder.count() };
};

export function dayFile(h, date = DATE) {
  const recorder = h.ns.instances.get(date);
  return JSON.parse(JSON.stringify(recorder.dayFile(recorder.read('meta'))));
}

export function readingsOf(file) {
  let t = file.t0;
  return file.samples.flatMap(([dt, svc, ...buses]) => {
    t += dt;
    return Array.from({ length: buses.length / 4 }, (_, i) => {
      const [plate, lat, lon, along] = buses.slice(i * 4, i * 4 + 4);
      return {
        t,
        svc: file.services[svc],
        plate: file.plates[plate],
        lat: file.origin[1] + lat / file.q,
        lon: file.origin[0] + lon / file.q,
        along,
      };
    });
  });
}
