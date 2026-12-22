import net from 'node:net';

const EVERY_MS = 250;
const SLOW_MS = 100;
const LOOK_AGAIN_MS = 20;

export class Canary {
  stalls = [];
  #open = new Set();
  #broken = null;

  constructor({ connect, now = Date.now, wait = (ms) => new Promise((done) => setTimeout(done, ms)), everyMs = EVERY_MS }) {
    Object.assign(this, { connect, now, wait, everyMs });
  }

  async probe() {
    const probe = { from: this.now() };
    this.#open.add(probe);
    const failure = await this.connect().then(
      () => null,
      (err) => err,
    );
    this.#open.delete(probe);
    const to = this.now();
    if (to - probe.from > SLOW_MS) this.stalls.push({ from: probe.from, to });
    else if (failure) this.#broken = failure;
  }

  #waiting() {
    return [...this.#open].filter((probe) => this.now() - probe.from > SLOW_MS);
  }

  async calm() {
    const stalling = () => this.#waiting().length > 0 || this.now() <= (this.stalls.at(-1)?.to ?? -Infinity) + this.everyMs;
    while (stalling()) await this.wait(LOOK_AGAIN_MS);
  }

  async stalledIn({ from, to }) {
    const settled = to + this.everyMs + SLOW_MS;
    while (this.now() <= settled) await this.wait(LOOK_AGAIN_MS);
    if (this.#broken) throw new Error(`the stall canary can't connect: ${this.#broken.message}`);
    const seen = [...this.stalls, ...this.#waiting().map((probe) => ({ from: probe.from, to: Infinity }))];
    return seen.some((stall) => stall.from - this.everyMs <= to && stall.to + this.everyMs >= from);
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
  const canary = new Canary({ connect });
  const timer = setInterval(() => canary.probe(), canary.everyMs);
  canary.stop = () => {
    clearInterval(timer);
    for (const socket of sockets) socket.destroy();
    server.close();
  };
  return canary;
}
