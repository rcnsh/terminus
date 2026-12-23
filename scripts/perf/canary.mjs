import net from 'node:net';

const EVERY_MS = 250;
const SLOW_MS = 100;
const LOOK_AGAIN_MS = 20;
const CALM_WITHIN_MS = 120_000;
const AHEAD_MS = 1_000;

export class Canary {
  stalls = [];
  failure = null;
  probes = 0;
  #open = new Set();
  #lastStallEnded = -Infinity;

  constructor({ connect, now = Date.now, elapsed = now, wait = (ms) => new Promise((done) => setTimeout(done, ms)), everyMs = EVERY_MS }) {
    Object.assign(this, { connect, now, elapsed, wait, everyMs, since: now() });
  }

  async probe() {
    const probe = { started: this.elapsed() };
    this.probes++;
    this.#open.add(probe);
    const failure = await this.connect().then(
      () => null,
      (err) => err,
    );
    this.#open.delete(probe);
    const [to, ended] = [this.now(), this.elapsed()];
    this.failure = failure?.message ?? null;
    if (!failure && ended - probe.started <= SLOW_MS) return;
    this.stalls.push({ from: to - (ended - probe.started), to });
    this.#lastStallEnded = ended;
  }

  #waiting() {
    const [now, elapsed] = [this.now(), this.elapsed()];
    return [...this.#open]
      .filter((probe) => elapsed - probe.started > SLOW_MS)
      .map((probe) => ({ from: now - (elapsed - probe.started), to: Infinity }));
  }

  async calm() {
    const stalling = () => this.#waiting().length > 0 || this.elapsed() <= this.#lastStallEnded + this.everyMs;
    for (let waited = 0; stalling(); waited += LOOK_AGAIN_MS) {
      if (waited >= CALM_WITHIN_MS) throw new Error(`local connections were still stalling after ${CALM_WITHIN_MS / 1_000} s${this.why()}`);
      await this.wait(LOOK_AGAIN_MS);
    }
  }

  why() {
    return this.failure ? `, and the stall canary can't connect: ${this.failure}` : '';
  }

  async stalledIn({ from, to }) {
    const now = this.now();
    if (!(Number.isFinite(from) && Number.isFinite(to) && from <= to && from >= this.since - this.everyMs && to <= now + AHEAD_MS))
      throw new RangeError(
        `a run's time must lie between the canary's start (${this.since}) and now (${now}) on the canary's clock: ${from} to ${to}`,
      );
    const settled = this.elapsed() + to + this.everyMs + SLOW_MS - now;
    while (this.elapsed() <= settled) await this.wait(LOOK_AGAIN_MS);
    return [...this.stalls, ...this.#waiting()].some((stall) => stall.from - this.everyMs <= to && stall.to + this.everyMs >= from);
  }
}

export async function startCanary() {
  const sockets = new Set();
  const keep = (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket)).on('error', () => {});
    return socket;
  };
  const server = net.createServer((socket) => keep(socket).resume());
  await new Promise((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done));
  const { port } = server.address();
  const connect = () =>
    new Promise((done, fail) => {
      const socket = keep(net.connect(port, '127.0.0.1'));
      socket.once('error', fail).once('connect', () => {
        socket.resetAndDestroy();
        done();
      });
    });
  const canary = new Canary({ connect, elapsed: () => performance.now() });
  const timer = setInterval(() => canary.probe(), canary.everyMs);
  canary.stop = () => {
    clearInterval(timer);
    for (const socket of sockets) socket.destroy();
    server.close();
  };
  return canary;
}
