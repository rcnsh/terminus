import { execFile, execFileSync, spawn } from 'node:child_process';
import { constants, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { ROOT } from './stack.mjs';

const MAC = join(ROOT, 'apps/macos');
const BENCH_ID = 'sh.rcn.terminus.bench';
const PERF_LOG = 'sh.rcn.terminus.perf';
const run = promisify(execFile);

export function buildBench(scratch) {
  const args = ['build', '-c', 'release', '--arch', 'arm64', '-Xswiftc', '-DDEBUG', '--force-resolved-versions', '--scratch-path', scratch];
  execFileSync('swift', args, { cwd: MAC, stdio: ['ignore', 'ignore', 'inherit'] });
  return execFileSync('swift', [...args, '--show-bin-path'], { cwd: MAC, encoding: 'utf8' }).trim();
}

export async function bundleBench({ bin, dir, name, base }) {
  const id = `${BENCH_ID}.${name}`;
  const app = join(dir, `terminus bench ${name}.app`);
  const contents = join(app, 'Contents');
  const folder = join(dir, `state-${name}`);
  rmSync(app, { recursive: true, force: true });
  mkdirSync(join(contents, 'MacOS'), { recursive: true });
  mkdirSync(join(contents, 'Resources'), { recursive: true });
  const binary = join(contents, 'MacOS/Terminus');
  cpSync(join(bin, 'Terminus'), binary, { mode: constants.COPYFILE_FICLONE });
  for (const framework of ['Sparkle', 'MapLibre'])
    await run('ditto', [join(bin, `${framework}.framework`), join(contents, `Frameworks/${framework}.framework`)]);
  await run('install_name_tool', ['-add_rpath', '@executable_path/../Frameworks', binary]);
  cpSync(join(MAC, 'Support/zh-Hans.lproj'), join(contents, 'Resources/zh-Hans.lproj'), { recursive: true });
  const plist = join(contents, 'Info.plist');
  cpSync(join(MAC, 'Support/Info.plist'), plist);
  const values = { CFBundleIdentifier: id, CFBundleName: `terminus bench ${name}`, CFBundleDisplayName: `terminus bench ${name}` };
  for (const [key, value] of Object.entries({ ...values, TerminusBench: folder, TerminusAPI: base }))
    await run('plutil', ['-replace', key, '-string', value, plist]);
  for (const key of ['SUFeedURL', 'SUPublicEDKey']) await run('plutil', ['-remove', key, plist]);
  await run('codesign', ['--force', '--deep', '--sign', '-', app]);
  return { id, app, binary, folder, base };
}

const homeOf = (id) =>
  [
    `Application Support/${id}`,
    `Caches/${id}`,
    `HTTPStorages/${id}`,
    `HTTPStorages/${id}.binarycookies`,
    `Saved Application State/${id}.savedState`,
    `Preferences/${id}.plist`,
  ].map((path) => join(homedir(), 'Library', path));

export async function wipe({ id, folder }) {
  if (!id.startsWith(`${BENCH_ID}.`)) throw new Error(`${id} is not a bench build`);
  await run('defaults', ['delete', id]).catch(() => {});
  for (const path of [folder, ...homeOf(id)]) rmSync(path, { recursive: true, force: true });
}

export async function remove(bench) {
  await wipe(bench);
  const { stdout } = await run('getconf', ['DARWIN_USER_CACHE_DIR']);
  for (const path of [bench.app, join(stdout.trim(), bench.id)]) rmSync(path, { recursive: true, force: true });
}

export function signIn({ folder }, token) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(join(folder, 'device-token'), token, { mode: 0o600 });
}

export async function watchMarks() {
  const byPid = new Map();
  const args = ['stream', '--level', 'info', '--style', 'ndjson', '--predicate', `subsystem == "${PERF_LOG}"`];
  const child = spawn('/usr/bin/log', args, { stdio: ['ignore', 'pipe', 'inherit'] });
  process.on('exit', () => child.kill());
  const ready = Promise.withResolvers();
  child.on('exit', (code) => ready.reject(new Error(`log stream stopped (${code})`)));
  createInterface({ input: child.stdout }).on('line', (text) => {
    ready.resolve();
    if (!text.startsWith('{')) return;
    const { eventMessage = '', processID } = JSON.parse(text);
    const mark = parseMark(eventMessage);
    if (mark) byPid.get(processID)?.(mark);
  });
  await ready.promise;
  return {
    follow: (pid, heard) => byPid.set(pid, heard),
    forget: (pid) => byPid.delete(pid),
    stop: () => child.kill(),
  };
}

export function parseMark(text) {
  const found = /^perf (\w+) ([\d.]+) (cold|warm) at=([\d.]+)$/.exec(text);
  return found && { wait: found[1], ms: Number(found[2]), temp: found[3], at: Number(found[4]) };
}

const LONGEST_WAIT_MS = 45_000;
const QUIT_WITHIN_MS = 5_000;

export class BenchApp {
  constructor(bench, marks, { place = 'undecided', say = [] } = {}) {
    if (resolve(bench.app).startsWith('/Applications/') || !existsSync(bench.binary)) throw new Error(`can't run ${bench.app}`);
    const env = { ...process.env, TERMINUS_API_BASE: bench.base, TERMINUS_BENCH_LOCATION: place };
    this.child = spawn(bench.binary, ['-ApplePersistenceIgnoreState', 'YES'], { env, stdio: ['pipe', 'ignore', 'inherit'] });
    this.marks = marks;
    this.heard = [];
    this.waiting = [];
    this.gone = new Promise((done) => this.child.on('exit', done));
    this.gone.then((code) => this.waiting.forEach((w) => w.fail(new Error(`the app stopped (${code}) before ${w.wait}`))));
    marks.follow(this.child.pid, (mark) => this.hear(mark));
    for (const line of say) this.say(line);
  }

  say(line) {
    this.child.stdin.write(`${line}\n`);
  }

  hear(mark) {
    const i = this.waiting.findIndex((w) => w.wait === mark.wait);
    if (i < 0) this.heard.push(mark);
    else this.waiting.splice(i, 1)[0].done(mark);
  }

  forget(...waits) {
    this.heard = this.heard.filter((mark) => !waits.includes(mark.wait));
  }

  mark(wait) {
    const i = this.heard.findIndex((mark) => mark.wait === wait);
    if (i >= 0) return Promise.resolve(this.heard.splice(i, 1)[0]);
    return new Promise((done, fail) => {
      const late = setTimeout(() => {
        this.waiting = this.waiting.filter((w) => w !== entry);
        fail(new Error(`no ${wait} in ${LONGEST_WAIT_MS / 1_000} s (is the screen locked or asleep?)`));
      }, LONGEST_WAIT_MS);
      const settle = (then) => (value) => {
        clearTimeout(late);
        then(value);
      };
      const entry = { wait, done: settle(done), fail: settle(fail) };
      this.waiting.push(entry);
    });
  }

  async quit() {
    this.marks.forget(this.child.pid);
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    this.child.stdin.end('quit\n');
    const slow = setTimeout(() => this.child.kill('SIGKILL'), QUIT_WITHIN_MS);
    await this.gone;
    clearTimeout(slow);
  }
}
