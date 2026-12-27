import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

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

test('what is kept from a location covers arriving, being on the bus and the walk to the stop', () => {
  for (const line of [entry(SUMMARY.en, 'Your location</strong>'), entry(POLICY.en, "Today's trip")]) {
    assert.match(line, /whether you arrived or were on the bus/);
    assert.match(line, /walking time to your stop/);
  }
  for (const line of [entry(SUMMARY.zh, '你的位置</strong>'), entry(POLICY.zh, '今天的行程')]) {
    assert.match(line, /你是否已到达或在车上/);
    assert.match(line, /走到车站的时间/);
  }
});

test('the answer statistics name both walking times', () => {
  assert.match(POLICY.en, /anonymous statistics about answers:[^.]*the walk to the stop, the walk all the way there,/);
  assert.match(POLICY.zh, /关于答案的匿名统计：[^。]*走到车站的步行时间、全程步行的时间、/);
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

test('the browser list names the offline copy and leaves the clock to the saved settings', () => {
  const en = entry(POLICY.en, 'What the website keeps in your browser');
  assert.match(en, /your theme and the places you searched for/);
  assert.match(en, /works offline: your account's email, your settings and timetable, and today's classes and trip/);
  assert.doesNotMatch(en, /clock/);
  const zh = entry(POLICY.zh, '网站保存在你浏览器里的内容');
  assert.match(zh, /你的主题和你在网页应用中搜索过的地点/);
  assert.match(zh, /离线时也能使用：你的账户邮箱、设置和课表，以及今天的课和行程/);
  assert.doesNotMatch(zh, /时钟/);
  assert.doesNotMatch(POLICY.en, /theme and clock/);
  assert.doesNotMatch(POLICY.zh, /主题和时钟格式/);
});

test('request records, trip checks and button counts are described and kept three months', () => {
  const en = entry(POLICY.en, 'how each request went');
  assert.match(en, /checks your trip in the background/);
  assert.match(en, /counts presses of the trip buttons/);
  assert.match(en, /no account, email or location/);
  assert.match(
    POLICY.en,
    /<li>The statistics about answers,[^<]*records of requests and trip checks, the counts of button presses,[^<]*three months/,
  );
  const zh = entry(POLICY.zh, '每个请求的处理情况');
  assert.match(zh, /在后台检查你的行程/);
  assert.match(zh, /行程按钮被点了多少次/);
  assert.match(zh, /不包含账户、邮箱或位置/);
  assert.match(POLICY.zh, /<li>关于答案的统计、[^<]*请求和行程检查的记录、按钮点击的计数、[^<]*三个月/);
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
  assert.match(
    en,
    /trip history, today's trip, reminder choices and API keys are deleted, and its reports move to the account you signed in to/,
  );
  assert.match(en, /Only one of the two setups is kept/);
  const zh = between(POLICY.zh, 's2', 's3');
  assert.match(zh, /如果那个邮箱已经有账户/);
  assert.match(zh, /行程记录、今天的行程、提醒选择和 API 密钥会被删除，报告会转到你登录的账户/);
  assert.match(zh, /两份设置只保留一份/);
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
