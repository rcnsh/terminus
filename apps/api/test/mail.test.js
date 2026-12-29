import test from 'node:test';
import assert from 'node:assert/strict';

import { feedbackHtml, operatorHtml } from '../src/site/mail.ts';

const origin = 'https://terminus.run';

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
