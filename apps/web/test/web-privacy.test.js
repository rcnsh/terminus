import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { FEEDBACK_KEEP_DAYS } from '../../api/src/ops/feedback.ts';

const page = (path) => fs.readFileSync(new URL(`../public/privacy/${path}index.html`, import.meta.url), 'utf8');
const SUMMARY = { en: page(''), zh: page('zh/') };
const POLICY = { en: page('policy/'), zh: page('policy/zh/') };
const MONTHS = 'January February March April May June July August September October November December'.split(' ');
const listing = (app) => fs.readFileSync(new URL(`../../${app}/store/listing.md`, import.meta.url), 'utf8');

function entry(html, title) {
  const line = html.split('\n').find((l) => l.includes(`<strong>${title}`));
  assert.ok(line, title);
  return line;
}

function updated(html) {
  const en = html.match(/Last updated (\d+) (\w+) (\d+)/);
  if (en) return [Number(en[3]), MONTHS.indexOf(en[2]) + 1, Number(en[1])];
  return html
    .match(/最后更新：(\d+) 年 (\d+) 月 (\d+) 日/)
    .slice(1)
    .map(Number);
}

test('the four privacy pages carry the same last updated date', () => {
  const dates = [SUMMARY.en, SUMMARY.zh, POLICY.en, POLICY.zh].map(updated);
  for (const date of dates) assert.deepEqual(date, dates[0]);
});

test('saved settings name the hall or college and the pinned stops, and favourites once', () => {
  for (const { en, zh } of [SUMMARY, POLICY]) {
    const settings = entry(en, 'Your settings');
    assert.match(settings, /the hall or college that goes with them/);
    assert.match(settings, /favourites and the names you give them, pinned stops/);
    assert.doesNotMatch(settings, /stop names only|saved places|places you save/);
    const zhSettings = entry(zh, '你的设置');
    assert.match(zhSettings, /对应的宿舍或学院/);
    assert.match(zhSettings, /收藏和你给它们起的名称、固定的车站/);
    assert.doesNotMatch(zhSettings, /只有车站名称|保存的地点/);
  }
});

test('the check for being at home says what is kept of it', () => {
  assert.match(
    entry(POLICY.en, 'Your location.'),
    /which residence that check finds is never stored, only that you've arrived when your next trip is home/,
  );
  assert.match(entry(POLICY.zh, '你的位置。'), /检查得出的是哪个宿舍从不保存，如果下一次行程是回家，只保留你已到达/);
});

test('what is kept from a location covers the stop and bus, arriving, being on the bus and the walk to the stop', () => {
  for (const line of [entry(SUMMARY.en, 'Your location</strong>'), entry(POLICY.en, "Today's trip")]) {
    assert.match(line, /the stop and bus chosen[^:.]*, and that your location was used to choose them/);
    assert.match(line, /whether you arrived or were on the bus/);
    assert.match(line, /walking time to your stop/);
  }
  for (const line of [entry(SUMMARY.zh, '你的位置</strong>'), entry(POLICY.zh, '今天的行程')]) {
    assert.match(line, /选的车站和巴士，以及选择时用了你的位置/);
    assert.match(line, /你是否已到达或在车上/);
    assert.match(line, /走到车站的时间/);
  }
});

test('answers are counted by when and how sure alone, and API keys keep only when they were last used', () => {
  const en = entry(POLICY.en, 'answers</strong>');
  assert.match(en, /says only when the answer was given and how sure it was/);
  assert.match(en, /nothing about the stop, the bus, where you were or where you were going, and carries no account/);
  assert.match(entry(POLICY.en, 'API keys you make'), /last used\. The key itself is stored only as a one-way hash\.<\/li>$/);
  const zh = entry(POLICY.zh, '答案</strong>');
  assert.match(zh, /只包含答案是什么时候给出的，以及它有多可靠/);
  assert.match(zh, /没有车站、巴士、你在哪里或要去哪里，也不包含账户/);
  assert.match(entry(POLICY.zh, '你创建的 API 密钥'), /最后使用的时间。密钥本身只以单向哈希的形式保存。<\/li>$/);
});

test('the iPhone’s start token, reminder and clock settings are listed', () => {
  const devices = entry(POLICY.en, 'Your devices');
  assert.match(devices, /the token that lets terminus start one \(from iOS 17\.2, while Live trip updates is on\)/);
  assert.match(devices, /whether departure reminders are on, and the language and clock format/);
  assert.match(
    entry(POLICY.en, 'Apple Push Notification service'),
    /a token that lets terminus start a Live Activity, removed when you turn that setting off/,
  );
  const zhDevices = entry(POLICY.zh, '你的设备');
  assert.match(zhDevices, /让 terminus 启动实时活动的令牌（iOS 17\.2 起，仅在“实时行程更新”开启时）/);
  assert.match(zhDevices, /是否开启出发提醒，以及它的通知所用的语言和时钟格式/);
  assert.match(entry(POLICY.zh, 'Apple 推送通知服务'), /让 terminus 启动实时活动的令牌，关闭该设置时会删除/);
});

const between = (html, from, to) => html.slice(html.indexOf(`id="${from}"`), html.indexOf(`id="${to}"`));

test('saved settings name the bus preference and the allowance for packed buses', () => {
  assert.match(entry(POLICY.en, 'Your settings'), /whether to prefer the bus over walking, whether to allow for packed buses/);
  assert.match(entry(POLICY.zh, '你的设置'), /是否优先搭巴士、是否考虑巴士很挤的情况/);
});

test('the crowd count is of packed buses', () => {
  const count = entry(POLICY.en, 'How full buses are');
  assert.match(count, /how often that service is packed at that stop/);
  assert.doesNotMatch(count, /busy/);
  assert.match(entry(POLICY.zh, '巴士有多挤'), /很挤/);
});

test('the browser list covers every storage name the scripts spell out, and what signing out leaves', () => {
  const en = entry(POLICY.en, 'What the website keeps in your browser');
  const zh = entry(POLICY.zh, '网站保存在你浏览器里的内容');
  const kept = {
    'terminus-theme': [/your theme, language and clock format/, /你的主题、语言和时钟格式/],
    'terminus-lang': [/your theme, language and clock format/, /你的主题、语言和时钟格式/],
    'terminus.clock': [/your theme, language and clock format/, /你的主题、语言和时钟格式/],
    'terminus.errorReports': [/whether you turned off crash and performance reports/, /是否关闭了崩溃和性能报告/],
    'install-dismissed': [/closed the tip about adding terminus to your Home Screen/, /关掉了把 terminus 添加到主屏幕的提示/],
    'added-places': [/the places you searched for/, /搜索过的地点/],
    'pinned-count': [/how many stops you pinned/, /固定了多少个车站/],
    'terminus.last-asked': [/when the web app last updated today's trips/, /上次更新今天行程的时间/],
    'terminus.timingsSent': [/last sent loading times/, /上次发送加载时间的时间/],
    'terminus.account': [/codes that stand for the account last used there/, /代表上次在这里使用的账户/],
    'terminus.push-account': [/the one that turned on notifications/, /开启通知的账户的代码/],
    'terminus.setup': [/how far you got in setup/, /设置进行到哪一步/],
    'terminus.say': [/what to show on the next page/, /下一页要显示什么/],
  };
  const notes = [
    'terminus-lang-applied',
    'terminus-lang-followed',
    ...['ended', 'moved', 'carried', 'arriving'].map((k) => `terminus.${k}`),
  ];
  const caches = ['shell-', 'state-v1', 'signed-out', 'data-v3', 'map-v1'];
  const root = new URL('../public/', import.meta.url);
  const scripts = fs
    .readdirSync(root, { recursive: true })
    .filter((path) => /\.(js|html)$/.test(path) && !/^(admin|vendor)\//.test(path))
    .map((path) => [path, fs.readFileSync(new URL(path, root), 'utf8')]);
  const LITERAL = /^(['"`])([\w.-]+)(?:\$\{.*\})?\1$/;
  const named = (arg, path) => {
    const own = LITERAL.exec(arg);
    if (own) return own[2];
    const givenIn = (text) => new RegExp(`\\b(?:const|let|var) ${arg.replace(/\$/g, '\\$&')} = ((['"\`]).*?\\2);`).exec(text)?.[1];
    const given = [path, ...scripts.map(([other]) => other)].map((at) => givenIn(scripts.find(([other]) => other === at)[1])).find(Boolean);
    return given && LITERAL.exec(given)?.[2];
  };
  const passedOn = ['assets/storage.js key', 'assets/i18n.js k', 'sw.js name', 'sw.js shell'];
  const written = (call) =>
    scripts.flatMap(([path, text]) =>
      [...text.matchAll(call)]
        .filter(([, arg]) => !passedOn.includes(`${path} ${arg}`))
        .map(([, arg]) => named(arg.trim(), path) ?? assert.fail(`${path} saves under ${arg}, whose name this test cannot find`)),
    );
  const spelled = scripts.flatMap(([, text]) => [...text.matchAll(/(['"`])(terminus[.-][A-Za-z-]+)\1/g)].map(([, , name]) => name));
  const stored = new Set([
    ...spelled,
    ...written(/\b(?:local|perTab)\.set\(\s*([^,()]+),/g),
    ...written(/\b(?:localStorage|sessionStorage|area\(\))\.setItem\(\s*([^,()]+),/g),
  ]);
  for (const name of written(/\bcaches\.open\(\s*([^,()]+)\)/g))
    assert.ok(caches.includes(name), `the cache ${name} is not in the policy's list`);
  const others = scripts.filter(([, text]) => /\bindexedDB\b|\bdocument\.cookie\s*=[^=]/.test(text)).map(([path]) => path);
  assert.deepEqual(others, ['assets/i18n.js'], 'a script keeps something in a new way, which the policy must name');
  for (const name of Object.keys(kept)) assert.ok(stored.has(name), `${name} is no longer stored`);
  for (const name of stored) assert.ok(name in kept || notes.includes(name), `${name} is stored but not in the policy's list`);
  for (const [inEnglish, inChinese] of Object.values(kept)) {
    assert.match(en, inEnglish);
    assert.match(zh, inChinese);
  }
  assert.match(en, /your account's email, your timetable's semester, your favourites, and today's classes and trips/);
  assert.match(zh, /你的账户邮箱、课表所属的学期、收藏，以及今天的课和行程/);
  assert.match(en, /removes the places, the number of pinned stops and the copy of the answers\. The rest stays until you clear/);
  assert.match(zh, /清除这些地点、固定车站的数量和答案的副本。其余内容会一直保留，直到你在浏览器里清除/);
});

test('request records are described, and what is no longer recorded is named only as running out in three months', () => {
  const en = entry(POLICY.en, 'how each request went');
  assert.match(en, /no account, email or location/);
  assert.doesNotMatch(en, /trip/);
  assert.match(POLICY.en, /<li>The counts of answers,[^<]*the records of requests,[^<]*three months/);
  assert.match(
    POLICY.en,
    /no longer records: journey details and arrival times, trip checks, button presses, settings in total, and requests/,
  );
  assert.doesNotMatch(POLICY.en, /how many have each setting|counts presses|checks your trip/);
  const zh = entry(POLICY.zh, '每个请求的处理情况');
  assert.match(zh, /不包含账户、邮箱或位置/);
  assert.doesNotMatch(zh, /行程/);
  assert.match(POLICY.zh, /<li>答案的计数、[^<]*请求的记录、[^<]*三个月/);
  assert.match(POLICY.zh, /已不再记录的统计也是如此：行程详情和到站时间、行程检查、按钮点击、各项设置的总数，以及用 API 密钥发出的请求/);
  assert.doesNotMatch(POLICY.zh, /每项设置各有多少账户|按钮被点了多少次|后台检查你的行程/);
});

test('only the Android app is said to send the HTTP version', () => {
  const en = entry(POLICY.en, 'loading times');
  assert.match(en, /whether the connection was Wi-Fi or mobile data\. Only the Android app also says which version of HTTP/);
  const zh = entry(POLICY.zh, '加载时间');
  assert.match(zh, /网络是 Wi-Fi 还是移动数据。只有 Android 应用还会记录用的是哪个版本的 HTTP/);
});

test('the controls name what can be edited, cleared, downloaded and asked for', () => {
  const en = between(POLICY.en, 's6', 's7');
  assert.doesNotMatch(en, /edit everything/);
  assert.match(en, /see and change your timetable and settings/);
  assert.match(en, /today's trip and your reports included/);
  assert.match(en, /single report deleted, email <a href="mailto:privacy@terminus\.run">/);
  const zh = between(POLICY.zh, 's6', 's7');
  assert.doesNotMatch(zh, /编辑上面的所有内容/);
  assert.match(zh, /查看和更改你的课表和设置/);
  assert.match(zh, /包括今天的行程和你的报告/);
  assert.match(zh, /只删除某一份报告，请发邮件到<a href="mailto:privacy@terminus\.run">/);
});

test('signing in to an existing account says what goes with the one without an email', () => {
  const en = between(POLICY.en, 's2', 's3');
  assert.match(en, /If that email already has an account/);
  assert.match(en, /today's trip and its API keys are deleted, and its reports move to the account you signed in to/);
  assert.match(en, /joined from both accounts, such as pinned stops, up to the limit of 8\. Otherwise only one of the two setups is kept/);
  const zh = between(POLICY.zh, 's2', 's3');
  assert.match(zh, /如果那个邮箱已经有账户/);
  assert.match(zh, /它今天的行程和 API 密钥会被删除，报告会转到你登录的账户/);
  assert.match(zh, /由两个账户合并而成，例如固定的车站（最多 8 个）。除此之外，两份设置只保留一份/);
});

test('reports are kept as long as the sweep keeps them, and emailed without the note', () => {
  for (const { en, zh } of [SUMMARY, POLICY]) {
    assert.match(entry(en, 'Reports you send'), new RegExp(`for ${FEEDBACK_KEEP_DAYS} days.*without your note`));
    assert.match(entry(zh, '你发送的报告'), new RegExp(`${FEEDBACK_KEEP_DAYS} 天.*不包含你的说明`));
  }
  assert.ok(POLICY.en.includes(`<li>Reports are deleted after ${FEEDBACK_KEEP_DAYS} days.</li>`));
  assert.ok(POLICY.zh.includes(`<li>报告在 ${FEEDBACK_KEEP_DAYS} 天后删除。</li>`));
});

test('the store listings say packed, and the account deletion link opens the section it names', () => {
  for (const app of ['ios', 'android']) {
    assert.match(listing(app), /often packed at that stop and time/);
    assert.doesNotMatch(listing(app), /often busy/);
  }
  const [, id, section] = listing('android').match(
    /Account deletion URL:\*\* https:\/\/terminus\.run\/privacy\/policy\/#(\w+) \(section "([^"]+)"\)/,
  );
  assert.ok(POLICY.en.includes(`<h2 id="${id}">${section}</h2>`));
});

test('the store listings promise only the data and deletion the policy gives', () => {
  for (const app of ['ios', 'android']) {
    assert.match(listing(app), /Download what terminus keeps with your account from Settings\./);
    assert.match(listing(app), /from Settings \(with an email added, from the account page\)/);
    assert.match(listing(app), /下载 terminus 随你的账户保存的数据。/);
    assert.match(listing(app), /（添加邮箱后在账户页面删除）/);
    assert.match(listing(app), /Public buses are off until turned on in Settings(, and their times come from| and use) LTA DataMall\./);
  }
});

test('the store listings stay within the stores’ character limits', () => {
  for (const app of ['ios', 'android']) {
    const blocks = [...listing(app).matchAll(/^```\n([\s\S]*?)\n```$/gm)].map(([, text]) => text);
    const long = blocks.filter((text) => /^terminus (tells you|告诉你)/.test(text));
    assert.equal(long.length, 2, app);
    for (const text of long) assert.ok(text.length <= 4000, `${app}: ${text.length}`);
  }
});

test('the store listings say what an email is needed for', () => {
  for (const app of ['ios', 'android']) {
    assert.match(listing(app), /on another device, send feedback or report a wrong answer\./);
    assert.match(listing(app), /只有想在其他设备上使用 terminus、发送反馈或报告答案不对时才需要。/);
    assert.match(listing(app), /only unlocks sending feedback and reporting a wrong answer/);
    assert.doesNotMatch(listing(app), /unlocks nothing extra/);
  }
});

test('the store listings show the ride only when the location puts you on the bus', () => {
  for (const app of ['ios', 'android']) {
    assert.match(listing(app), /After your bus leaves, if your location shows you're on it, terminus shows/);
    assert.match(listing(app), /巴士开走后，如果你的位置显示你在车上，terminus 会显示/);
    assert.doesNotMatch(listing(app), /takes it you're on it and shows/);
    assert.doesNotMatch(listing(app), /当作你已经上车/);
  }
});
