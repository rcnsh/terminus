import test from 'node:test';
import assert from 'node:assert/strict';

import { deviceAddedHtml, feedbackHtml, operatorHtml, signInHtml } from '../src/site/mail.ts';
import { m, withLang } from '../src/i18n.ts';

const origin = 'https://terminus.run';
const link = `${origin}/auth/verify?t=abc_DEF-123`;

test('the website sign-in email has the code, the link as a button, and why it came', async () => {
  const why = withLang('en', m).codeWhyWeb('terminus.run');
  const html = await signInHtml({ origin, beta: false, code: 'K7Q2XZ', link, why });
  assert.match(html, /^<!DOCTYPE html/);
  assert.match(html, /<html[^>]* lang="en"/);
  assert.match(html, />K7Q2XZ</);
  assert.ok(html.includes(`href="${link}"`));
  assert.ok(html.includes(withLang('en', m).codeLinkButton));
  assert.ok(html.includes('If that wasn&#x27;t you') || html.includes("If that wasn't you"));
  assert.doesNotMatch(html, />beta</);
});

test('a sign-in email says the code and the link both sign in, in both languages', () => {
  const said = (code) => withLang(code, () => [m().codeWhyWeb('terminus.run'), m().codeWhyApp('terminus.run', 'Pixel')]);
  for (const why of said('en')) assert.match(why, /nothing happens unless you use the code or the link\.$/i);
  for (const why of said('zh')) assert.match(why, /不使用验证码或链接，就不会发生任何事。$/);
});

test('the app sign-in email names the device, escaped, and is in Chinese when asked', async () => {
  const device = '<b>Pixel</b> & co';
  const html = await withLang('zh', () => signInHtml({ origin, beta: true, code: 'K7Q2XZ', link, device, why: 'x' }));
  assert.match(html, /<html[^>]* lang="zh-Hans"/);
  assert.ok(html.includes(withLang('zh', m).codeHeading));
  assert.ok(html.includes(withLang('zh', m).codeOtherDeviceButton));
  assert.ok(!html.includes('<b>Pixel</b>'), 'a device name is text, never markup');
  assert.ok(html.includes('&lt;b&gt;Pixel&lt;/b&gt; &amp; co'));
  assert.match(html, />beta</, 'the beta says so');
});

test('the device-added email links to the account page', async () => {
  const html = await deviceAddedHtml({ origin, beta: false, device: 'MacBook Air', when: '2026-10-11 09:30 Singapore time', site: origin });
  assert.ok(html.includes(`href="${origin}/account"`));
  assert.ok(html.includes('terminus was added to MacBook Air'));
});

test('an operator email keeps commands and responses in a box, as written', async () => {
  const text =
    'The NUS bus feed stopped answering.\n\nTo undo it, from apps/api:\n  pnpm exec cf kv keys delete x\n\nNUS\'s full response:\n{"code":"401"}';
  const html = await operatorHtml({ origin, beta: false, subject: 'terminus: NUS bus feed is down', text });
  assert.match(html, /<h1[^>]*>NUS bus feed is down<\/h1>/);
  assert.match(html, />To undo it, from apps\/api:<\/p><pre[^>]*>pnpm exec cf kv keys delete x<\/pre>/);
  assert.match(html, />NUS&#x27;s full response:<\/p><pre[^>]*>\{&quot;code&quot;:&quot;401&quot;\}<\/pre>/);
});

test('a report shows the app, the time and where the rest is', async () => {
  const html = await feedbackHtml({
    origin,
    beta: false,
    id: 'fb_1',
    what: 'Feedback',
    from: 'Web',
    at: Date.parse('2026-10-11T03:05:00Z'),
    reason: null,
    onDashboard: 'Who sent it and their note are on the dashboard',
  });
  assert.match(html, /<h1[^>]*>Feedback<\/h1>/);
  assert.match(html, /Web · 11 Oct 2026, 11:05 Singapore time/);
  assert.ok(html.includes(`href="${origin}/admin"`));
  assert.match(html, /Report fb_1\. Who sent it and their note are on the dashboard, not in this email\./);
});

test('a wrong answer shows the reason they picked', async () => {
  const html = await feedbackHtml({
    origin,
    beta: false,
    id: 'fb_2',
    what: 'A wrong answer',
    from: 'Android 3.1.0',
    at: 0,
    reason: 'The bus never came',
    onDashboard: 'Who sent it and the answer they saw are on the dashboard',
  });
  assert.match(html, /<span[^>]*>The bus never came<\/span>/);
  assert.match(html, /Who sent it and the answer they saw are on the dashboard/);
});
