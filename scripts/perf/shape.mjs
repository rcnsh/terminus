import { Duplex } from 'node:stream';

const TIMER_LATENESS_MS = 5;
const PACKET_BYTES = 1_460;
const SEGMENT_MS = 4;
const IMMEDIATES_TO_REACH_THE_SOCKET = 3;

export const realClock = {
  now: () => performance.now(),
  at(time, run) {
    const timer = setTimeout(run, Math.max(0, Math.ceil(time - performance.now())));
    return () => clearTimeout(timer);
  },
};

export class Lane {
  constructor({ bitsPerSecond, delayMs, clock = realClock }) {
    this.bitsPerSecond = bitsPerSecond;
    this.delayMs = delayMs;
    this.clock = clock;
    this.freeAt = 0;
    this.bytes = 0;
    this.segmentBytes = Math.max(PACKET_BYTES, Math.floor((bitsPerSecond / 8_000) * SEGMENT_MS));
  }

  reserve(bytes, readyAt = this.clock.now()) {
    this.freeAt = Math.max(this.freeAt, readyAt) + (bytes * 8_000) / this.bitsPerSecond;
    this.bytes += bytes;
    return { sentAt: this.freeAt, arrivesAt: this.freeAt + this.delayMs };
  }
}

export class LaneWriter {
  constructor(lane, { openAt = 0, deliver }) {
    this.lane = lane;
    this.clock = lane.clock;
    this.openAt = openAt;
    this.deliver = deliver;
    this.lastSentAt = -Infinity;
    this.lastArrivesAt = openAt;
    this.arrivals = [];
    this.cancels = new Set();
    this.closed = false;
  }

  schedule(time, run) {
    const cancel = this.clock.at(time, () => {
      this.cancels.delete(cancel);
      if (!this.closed) run();
    });
    this.cancels.add(cancel);
  }

  readyAt() {
    const now = this.clock.now();
    return now - this.lastSentAt < TIMER_LATENESS_MS ? this.lastSentAt : now;
  }

  arrive(time, item) {
    this.arrivals.push({ time, item });
    this.schedule(time, () => {
      while (this.arrivals.length && this.arrivals[0].time <= time) this.deliver(this.arrivals.shift().item);
    });
  }

  send(data, sent) {
    if (!data.length) return sent();
    if (this.clock.now() < this.openAt) return this.sendOnceOpen(data, sent);
    const segment = data.subarray(0, this.lane.segmentBytes);
    const { sentAt, arrivesAt } = this.lane.reserve(segment.length, this.readyAt());
    this.lastSentAt = sentAt;
    this.lastArrivesAt = arrivesAt;
    this.arrive(arrivesAt, segment);
    this.schedule(sentAt, () => this.send(data.subarray(segment.length), sent));
  }

  sendOnceOpen(data, sent) {
    this.schedule(this.openAt, () => {
      this.lastSentAt = this.openAt;
      this.send(data, sent);
    });
  }

  end(item) {
    this.arrive(Math.max(this.lastArrivesAt, this.clock.now()), item);
  }

  close() {
    this.closed = true;
    for (const cancel of this.cancels) cancel();
    this.cancels.clear();
    this.arrivals = [];
  }
}

export class ShapedSocket extends Duplex {
  constructor(raw, { up, down, handshakeMs }) {
    super({ allowHalfOpen: true });
    this.raw = raw;
    const openAt = up.clock.now() + handshakeMs;
    this.up = new LaneWriter(up, { openAt, deliver: (chunk) => this.push(chunk) });
    this.down = new LaneWriter(down, { openAt, deliver: (chunk) => (chunk === null ? raw.end() : raw.write(chunk)) });
    this.sending = false;
    raw.on('data', (chunk) => {
      raw.pause();
      this.up.send(chunk, () => raw.resume());
    });
    raw.on('end', () => this.up.end(null));
    raw.on('error', () => this.destroy());
    raw.on('close', () => this.destroy());
  }

  _read() {}

  _write(chunk, _encoding, done) {
    this.sending = true;
    this.down.send(chunk, () => {
      this.sending = false;
      done();
      if (!this.sending) this.emit('idle');
    });
  }

  _final(done) {
    this.down.end(null);
    done();
  }

  _destroy(err, done) {
    this.up.close();
    this.down.close();
    this.raw.destroy();
    done(err);
  }
}

const reachesTheSocket = async () => {
  for (let i = 0; i < IMMEDIATES_TO_REACH_THE_SOCKET; i++) await new Promise((done) => setImmediate(done));
};

export class Turns {
  constructor(socket, settled = reachesTheSocket) {
    this.socket = socket;
    this.settled = settled;
    this.waiting = [];
    this.giving = false;
    socket.on('idle', () => this.give());
  }

  take(write) {
    this.waiting.push(write);
    this.give();
  }

  async give() {
    if (this.giving) return;
    this.giving = true;
    while (this.waiting.length && !this.socket.sending) {
      this.waiting.shift()();
      await this.settled();
    }
    this.giving = false;
  }
}
