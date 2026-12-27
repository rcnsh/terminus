import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const page = (path) => fs.readFileSync(new URL(`../public/privacy/${path}index.html`, import.meta.url), 'utf8');
const SUMMARY = { en: page(''), zh: page('zh/') };
const POLICY = { en: page('policy/'), zh: page('policy/zh/') };
const MONTHS = 'January February March April May June July August September October November December'.split(' ');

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
