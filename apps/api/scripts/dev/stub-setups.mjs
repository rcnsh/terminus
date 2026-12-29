import { NO_CLIENT, hashToken, openSession } from '../../src/accounts/accounts.ts';
import { MAX_DEVICES, giveRestoreTicket, newPairCode } from '../../src/accounts/devices.ts';

const NEVER = 9_999_999_999_999;
const APP_VERSION = '4.0.0';

const device = (platform, name) => ({ platform, name });
const NAMES = { ios: 'iPhone', android: 'Pixel 9', mac: 'MacBook Air', web: 'Safari on Mac' };
const SEVERAL = ['ios', 'android', 'web'];
const SPARE = [device('mac', 'MacBook Pro'), device('web', 'Chrome on Windows'), device('android', 'Galaxy S25')];

export const RIDER = 'test-user';
export const SETUPS = ['one', 'watch', 'several', 'full'];
export const CALLERS = Object.keys(NAMES);

export const FIXED_CODES = [
  { code: 'TEST67', devices: 'one', platform: 'ios' },
  { code: 'TEST78', devices: 'one', platform: 'ios' },
  { code: 'TEST89', devices: 'one', platform: 'ios' },
  { code: 'TEST22', devices: 'several', platform: 'web' },
  { code: 'TEST55', devices: 'full', platform: 'ios' },
];

export function setupAsked(params) {
  const devices = params.get('devices') ?? 'one';
  const platform = params.get('platform') ?? 'ios';
  if (!SETUPS.includes(devices)) return { error: `devices must be ${SETUPS.join(', ')}\n` };
  if (!CALLERS.includes(platform)) return { error: `platform must be ${CALLERS.join(', ')}\n` };
  if (devices === 'watch' && platform !== 'ios') return { error: 'only an iPhone has a watch\n' };
  return { devices, platform };
}

export function riderProfile(db, first) {
  db._db.prepare("INSERT OR IGNORE INTO users (id, created, last_seen, via) VALUES (?, 0, 0, 'web')").run(RIDER);
  db._db.prepare('INSERT OR IGNORE INTO profiles (user_id, json, updated) VALUES (?, ?, 1)').run(RIDER, JSON.stringify(first));
  return JSON.parse(db._db.prepare('SELECT json FROM profiles WHERE user_id = ?').get(RIDER).json);
}

function roster(devices, platform) {
  if (devices === 'one' || devices === 'watch') return [device(platform, NAMES[platform])];
  const some = [...new Set([...SEVERAL, platform])].map((p) => device(p, NAMES[p]));
  return devices === 'full' ? [...some, ...SPARE].slice(0, MAX_DEVICES) : some;
}

let made = 0;

export async function makeSetup(db, { devices, platform }, profile, nowMs) {
  const id = `stub-${++made}`;
  db._db.prepare("INSERT INTO users (id, created, last_seen, via) VALUES (?, ?, ?, 'app')").run(id, nowMs, nowMs);
  db._db.prepare('INSERT INTO profiles (user_id, json, updated) VALUES (?, ?, 1)').run(id, JSON.stringify(profile));
  const join = ({ platform: p, name }) => {
    const client = p === 'web' ? NO_CLIENT : { platform: p, client: `${p}/${APP_VERSION}` };
    return openSession(db, id, p === 'web' ? 'web' : 'device', name, nowMs, client);
  };
  let token;
  for (const d of roster(devices, platform)) {
    const joined = await join(d);
    if (d.platform === platform) token ??= joined;
    if (d.platform === 'ios' && devices !== 'one') await addWatch(db, joined, await join(device('ios', 'Apple Watch')));
  }
  return { id, token };
}

async function addWatch(db, phone, watch) {
  db._db
    .prepare('UPDATE sessions SET phone = ?, client = ? WHERE token_hash = ?')
    .run(await hashToken(phone), `ios-watch/${APP_VERSION}`, await hashToken(watch));
}

export async function makeCode(db, asked, profile, nowMs, code = newPairCode()) {
  const { id, token } = await makeSetup(db, asked, profile, nowMs);
  db._db.prepare('INSERT INTO pair_codes (code, user_id, expires, maker) VALUES (?, ?, ?, ?)').run(code, id, NEVER, await hashToken(token));
  return code;
}

export async function makeTicket(db, asked, profile, nowMs) {
  const { token } = await makeSetup(db, asked, profile, nowMs);
  return giveRestoreTicket(db, await hashToken(token));
}

export async function seedCodes(db, profile, nowMs) {
  const isThere = db._db.prepare('SELECT 1 FROM pair_codes WHERE code = ?');
  for (const { code, ...asked } of FIXED_CODES) if (!isThere.get(code)) await makeCode(db, asked, profile, nowMs, code);
}
