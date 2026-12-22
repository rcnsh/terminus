import { connect } from 'node:net';
import { pause } from './stack.mjs';

const EVERY_MS = 100;
const STALLED_MS = 180;
const QUIET_MS = 15_000;
const GIVE_UP_MS = 30 * 60_000;

export class Loopback {
  stalls = [];
  pending = new Set();

  constructor(port) {
    this.port = port;
    this.timer = setInterval(() => this.knock(), EVERY_MS);
  }

  knock() {
    const began = Date.now();
    this.pending.add(began);
    const socket = connect({ host: '127.0.0.1', port: this.port });
    let counted = false;
    const done = (failed) => {
      if (counted) return;
      counted = true;
      this.pending.delete(began);
      const until = Date.now();
      if (failed || until - began > STALLED_MS) this.stalls.push({ from: began, until });
      socket.destroy();
    };
    socket.once('connect', () => done(false));
    socket.on('error', () => done(true));
  }

  stalledSince(from) {
    const now = Date.now();
    return this.stalls.some((stall) => stall.until >= from) || [...this.pending].some((began) => now - began > STALLED_MS);
  }

  async quiet() {
    const began = Date.now();
    while (Date.now() - began < GIVE_UP_MS) {
      if (!this.stalledSince(Date.now() - QUIET_MS)) return Date.now() - began;
      await pause(500);
    }
    throw new Error('connections to 127.0.0.1 kept stalling for 30 minutes: this Mac cannot give true timings now');
  }

  stop() {
    clearInterval(this.timer);
  }
}
