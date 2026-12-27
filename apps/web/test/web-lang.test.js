import test from 'node:test';
import assert from 'node:assert/strict';
import { loadI18n, zh } from './_web.mjs';

test('t() fills {0} and {1}, a missing value with nothing', () => {
  const { t } = loadI18n({ stored: 'en' }).i18n;
  assert.equal(t('Leave in {0} min {1} s', 1, 5), 'Leave in 1 min 5 s');
  assert.equal(t('{0} and {0} again', 'D1'), 'D1 and D1 again');
  assert.equal(t('Leave in {0} min {1} s', 1), 'Leave in 1 min  s');
  assert.equal(t('No blanks'), 'No blanks');
  assert.equal(t('Zero: {0}', 0), 'Zero: 0');
  assert.equal(t('Null: {0}', null), 'Null: ');
});

test('in Chinese, t() gives the translation with its blanks filled, else the English', () => {
  const { t } = loadI18n({ stored: 'zh' }).i18n;
  const table = zh();
  assert.ok(table['Leave in {0} min']);
  assert.equal(t('Leave in {0} min', 4), table['Leave in {0} min'].replace('{0}', '4'));
  assert.equal(t('Not a sentence the site has {0}', 'D1'), 'Not a sentence the site has D1');
  assert.equal(loadI18n({ stored: 'en' }).i18n.t('Leave in {0} min', 4), 'Leave in 4 min');
});

test("the choice made on this browser first, then the browser's own languages", () => {
  const lang = (o) => loadI18n(o).i18n.lang;
  assert.equal(lang({ stored: 'zh', languages: ['en-GB'] }), 'zh');
  assert.equal(lang({ stored: 'en', languages: ['zh-CN'] }), 'en');
  assert.equal(lang({ languages: ['fr-FR', 'zh-TW', 'en'] }), 'zh');
  assert.equal(lang({ languages: ['en-GB', 'zh-CN'] }), 'en');
  assert.equal(lang({ languages: ['ZH'] }), 'zh');
  assert.equal(lang({ languages: ['fr', 'de'] }), 'en');
  assert.equal(lang({ languages: ['zha'] }), 'en');
  assert.equal(lang({ languages: [], language: 'zh-SG' }), 'zh');
  assert.equal(lang({ stored: 'fr', languages: ['zh-CN'] }), 'zh');
  assert.equal(loadI18n({ stored: 'fr' }).i18n.pref(), 'auto');
});

test('the cookie follows the choice, for the pages the server makes, and never makes it', () => {
  assert.match(loadI18n({ stored: 'zh' }).document.cookie, /^terminus-lang=zh; path=\/; max-age=31536000/);
  const left = loadI18n({ cookie: 'terminus-lang=zh', languages: ['en-SG'] });
  assert.equal(left.i18n.lang, 'en');
  assert.match(left.document.cookie, /^terminus-lang=; path=\/; max-age=0/);
  assert.equal(loadI18n({ stored: 'en', cookie: 'a=1; terminus-lang=en' }).document.cookie, 'a=1; terminus-lang=en');
  assert.equal(loadI18n({ cookie: 'a=1' }).document.cookie, 'a=1');
});

test('a Chinese page: zh.js loaded first, its language on <html>, the API asked in Chinese', () => {
  const page = loadI18n({ stored: 'zh', withZh: false });
  assert.deepEqual(page.written, ['<script src="/assets/zh.js"></script>']);
  assert.equal(page.document.documentElement.lang, 'zh-Hans');
  assert.equal(page.i18n.header, 'zh-Hans');
  assert.equal(page.i18n.locale, 'zh-CN');
  assert.equal(page.classes.has('i18n-wait'), false);
  const en = loadI18n({ stored: 'en' });
  assert.deepEqual(en.written, []);
  assert.equal(en.document.documentElement.lang, 'en');
  assert.equal(en.i18n.header, 'en');
  assert.equal(en.i18n.locale, undefined);
});

test("an account with no language of its own takes this browser's choice, never the last account's", () => {
  const visit = (entries) => {
    const page = loadI18n({ stored: 'zh' });
    for (const [k, v] of Object.entries(entries)) page.storage.setItem(k, v);
    return page;
  };
  const chosen = visit({});
  assert.equal(chosen.i18n.followAccount('auto'), 'zh');
  assert.equal(chosen.storage.getItem('terminus-lang'), 'zh');

  const followed = visit({ 'terminus-lang-followed': 'zh' });
  assert.equal(followed.i18n.followAccount('auto'), null);
  assert.equal(followed.storage.getItem('terminus-lang'), null, 'back to the browser’s own language');
  assert.equal(followed.storage.getItem('terminus-lang-applied'), 'auto');

  const again = visit({ 'terminus-lang-followed': 'zh' });
  again.i18n.setLang('en');
  assert.equal(again.i18n.followAccount('auto'), 'en', 'chosen here since');
});

test('the English original opened from a Chinese page is all in English, keeps the choice, and its switch goes to the Chinese page', () => {
  const alt = { altZh: '/privacy/zh/' };
  for (const chosen of [{ stored: 'zh' }, { languages: ['zh-CN'] }]) {
    const footer = { press: [], links: [], append: (a) => footer.links.push(a) };
    const page = loadI18n({ ...chosen, alt, footer, search: '?original', withZh: false });
    assert.equal(page.i18n.lang, 'en');
    assert.equal(page.document.documentElement.lang, 'en');
    assert.deepEqual(page.written, [], 'no Chinese is loaded');
    assert.deepEqual(page.went, []);
    assert.equal(page.storage.getItem('terminus-lang'), chosen.stored ?? null);
    assert.deepEqual(
      footer.links.map((a) => a.textContent),
      ['中文'],
    );
    footer.press[0]({ preventDefault() {} });
    assert.deepEqual(page.went, ['/privacy/zh/']);
    assert.equal(page.storage.getItem('terminus-lang'), 'zh');
  }
  assert.deepEqual(loadI18n({ stored: 'zh', alt }).went, ['/privacy/zh/']);
  assert.deepEqual(loadI18n({ stored: 'en', alt }).went, []);
  assert.deepEqual(loadI18n({ stored: 'en', alt: { altEn: '/privacy/' } }).went, ['/privacy/']);
  assert.equal(loadI18n({ stored: 'zh', search: '?original' }).i18n.lang, 'zh', 'a page with no Chinese one of its own is translated');
});
