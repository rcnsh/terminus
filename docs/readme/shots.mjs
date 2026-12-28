import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const { chromium } = await import(process.env.PLAYWRIGHT ? join(process.env.PLAYWRIGHT, 'index.mjs') : 'playwright');
const origin = 'http://localhost:8787';
const email = 'you@u.nus.edu';

const stub = spawn(process.execPath, ['scripts/dev/dev-stub.mjs'], { cwd: join(root, 'apps/api'), stdio: ['ignore', 'pipe', 'inherit'] });
let out = '';
stub.stdout.on('data', (d) => {
  out += d;
});
const until = async (test) => {
  for (let i = 0; i < 100 && !test(); i++) await new Promise((r) => setTimeout(r, 100));
};
await until(() => out.includes('localhost:8787'));

const tmp = mkdtempSync(join(tmpdir(), 'readme-shots-'));
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
try {
  const signIn = await browser.newContext();
  await signIn.request.post(`${origin}/__stub/freeze`);
  await signIn.request.post(`${origin}/api/auth/login`, { data: { email } });
  await until(() => /sign-in code: (\w{6})/.test(out));
  await signIn.request.post(`${origin}/api/auth/code`, { data: { email, code: out.match(/sign-in code: (\w{6})/)[1] } });
  const profile = await (await signIn.request.get(`${origin}/api/me/profile`)).json();
  const { accountTag } = await (await signIn.request.get(`${origin}/api/me`)).json();
  const pinned = await signIn.request.put(`${origin}/api/me/profile`, {
    headers: { 'x-terminus-account': accountTag },
    data: { ...profile, pinnedStops: ['COM3', 'PGP'] },
  });
  if (!pinned.ok()) throw new Error(`pinning the stops answered ${pinned.status()}`);
  const storageState = await signIn.storageState();
  await signIn.close();

  const webp = (png, to, width) =>
    execFileSync('cwebp', ['-quiet', '-q', '85', ...(width ? ['-resize', String(width), '0'] : []), png, '-o', join(root, to)]);
  const HOME_ROOM =
    '.tabbar { padding-bottom: 28px; min-height: calc(var(--tabbar-h) + 28px); } body.app { padding-bottom: calc(var(--tabbar-h) + 28px); }';
  const shoot = async (scheme, { name, to, viewport, path, signedIn = true, at = process.env.SHOTS_AT, act, clip, css, narrower = [] }) => {
    const ctx = await browser.newContext({
      viewport,
      deviceScaleFactor: 2,
      colorScheme: scheme,
      serviceWorkers: 'block',
      storageState: signedIn ? storageState : undefined,
    });
    const page = await ctx.newPage();
    if (at) await page.clock.install({ time: new Date(at) });
    await page.goto(origin + path);
    if (css) await page.addStyleTag({ content: css });
    await page.waitForTimeout(4000);
    if (act) await act(page);
    const png = join(tmp, `${name}-${scheme}.png`);
    await page.screenshot({ path: png, clip: clip && (await clip(page)) });
    webp(png, `${to}/${name}-${scheme}.webp`);
    for (const width of narrower) webp(png, `${to}/${name}-${scheme}-${width}.webp`, width);
    await ctx.close();
  };
  const tab = (name, then) => async (page) => {
    await page.locator('.tabbar').getByText(name, { exact: true }).click();
    await page.waitForTimeout(5000);
    if (then) await then(page);
  };
  const phone = { width: 390, height: 844 };

  for (const scheme of ['light', 'dark']) {
    await shoot(scheme, { name: 'now', to: 'docs/readme', viewport: phone, path: '/app/', css: HOME_ROOM });
    await shoot(scheme, { name: 'buses', to: 'docs/readme', viewport: phone, path: '/app/', css: HOME_ROOM, act: tab('Stops') });
    await shoot(scheme, {
      name: 'map',
      to: 'apps/web/public/assets/shots',
      viewport: { width: 1200, height: 700 },
      narrower: [1200],
      path: '/app/',
      act: tab('Map', async (page) => {
        await page.locator('.map-tab').getByText('D2', { exact: true }).first().click();
        await page.waitForTimeout(7000);
      }),
    });
  }
} finally {
  await browser.close();
  stub.kill();
  rmSync(tmp, { recursive: true, force: true });
}
