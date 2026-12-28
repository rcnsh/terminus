# Google Play listing

What goes into Play Console. The images are in this folder. Redraw the icon
and feature graphics with `swift apps/android/store/render.swift apps/android/store`:
`feature-graphic.png` for the main listing, `feature-graphic-zh.png` for the
Chinese translation (Play shows the main one in every language otherwise).
The icon is drawn full square, since Play rounds the corners and masks
nothing, so the mark is larger than on the launcher; its corners stay
inside the central 80% circle, so the same drawing is the web app's
maskable icon (`render.swift` with `apps/web/public/assets/icons` as a
second argument). The feature graphic says terminus is unofficial, since
NUS's name is on it in large type.
The phone screenshots are in `screenshots/`: 1080×1920, each an emulator capture at the phone's own 1280×2856
from `captures/` (taken against `apps/api/scripts/dev/dev-stub.mjs`: fake buses and a
test account, no real data) in a phone under a headline, drawn with
`node apps/android/store/frame.mjs`.

## App name (30 characters max)

The name says "for NUS" rather than leading with NUS, so it reads as an app that works with NUS's buses, not one made by NUS (Play's impersonation policy). The short description says it's unofficial, and the full one that it isn't affiliated. If Play rejects the name anyway, fall back to `terminus: campus bus planner`.

```
terminus: bus planner for NUS
```

## Short description (80 characters max)

```
When to leave for class, and which NUS shuttle bus to catch. Unofficial.
```

## Full description (4000 characters max)

```
terminus tells you when to leave for your next class at NUS, and which NUS shuttle bus to catch to get there on time. It's built for the NUS campus shuttles. You can also turn on public buses that stop on campus (fares apply).

Import your NUSMods timetable once a semester, and terminus plans the whole trip: the walk to the stop, the bus's live arrival, the ride, and the walk to your classroom. You get one answer: "Leave by 9:01 · catch the 9:06 R2 at PGP · arrive 9:16, 14 min early".

ONE ANSWER, ON YOUR HOME SCREEN
• The widget shows when to leave for your next class. Its buttons switch it to the buses near you, or the quickest way to your favourite places, without opening the app.
• A second widget, Buses near you, shows the next buses at your nearest stop. When there's room, the stop across the road or the next nearest is beside it.
• The whole trip at a glance, drawn like a bus's route map: the walk, the bus in its colour, and when you'll get there.
• A heads-up five minutes before you need to set off.
• If you're late, it says so and offers the quickest way there.
• If the bus you'd catch is often packed at that stop and time, it aims for one bus earlier.
• If a bus passes close to where you're going, it drops you there to walk the rest. If a further stop's bus gets you there sooner, it sends you to that stop.

IT FOLLOWS YOUR TRIP
• After your bus leaves, if your location shows you're on it, terminus shows the next stop and when you'll get there.
• If you miss it, it shows the next way there straight away.
• If you're not going, swipe it off today's list, on every device.

ANYWHERE ON CAMPUS
• Search any building, stop or room. The last five places you look up keep a tab of their own, and the newest one gets a button on the widget.
• Favourites: pick a stop, building or room and it's saved. The stops your classes use come first.
• Nearby: every bus at the stops around you, live, on both sides of the road.
• Stops: what's coming at any stop, with a switch to the one across the road if there is one, and where a service's buses are along its line.
• The map: every route in its colour on a street map of campus. Pick a service to see its buses moving live; tap a stop for what's coming. Works offline after the first look.

IT LEARNS, AND ASKS FIRST
• Keep missing the bus to one class? It offers to leave one bus earlier for it.
• Skipping a class every week? It offers to stop reminders for it.
Nothing changes unless you say yes, and every choice can be undone.

ALSO
• Today: your classes, when to leave for each, and the trip home.
• In English and Simplified Chinese (简体中文).
• Works with the terminus menu bar app for Mac and the website, on iPhone too. Add an email and they all show the same trip.

YOUR PRIVACY
• No sign-up: the app makes an account of its own. Adding an email is optional, and only needed to use terminus on another device, send feedback or report a wrong answer.
• Your location is used to find the stops near you and show where you are on the map, only while you use the app or tap a widget button. terminus doesn't keep your coordinates.
• No ads, no tracking, no analytics SDK.
• Download what terminus keeps with your account from Settings. Delete your account and everything with it from Settings (with an email added, from the account page), or clear just your trip history.

terminus is an independent app. It is not made by, endorsed by or affiliated with the National University of Singapore. Shuttle times come from NUS's public shuttle feed, and public bus times from LTA DataMall.
```

## Simplified Chinese listing (zh-CN)

Add it in Play Console under Store presence → Main store listing → Manage translations → Add your own translation → Chinese (Simplified) – zh-CN. The Chinese screenshots are in `screenshots/zh/`. Like the app's Chinese, it awaits a native speaker's review.

App name:

```
terminus：适用于 NUS 的巴士出行助手
```

Short description:

```
根据你的课表，告诉你什么时候出发上课、该搭哪一班 NUS 校园巴士。非官方应用。
```

Full description:

```
terminus 告诉你什么时候该出发去上 NUS 的下一节课，以及该搭哪一班 NUS 校园巴士才能准时到。terminus 专为 NUS 校园巴士设计，你也可以开启停靠校园的公共巴士（需另付车费）。

每学期导入一次 NUSMods 课表，terminus 就会规划整段行程：走到车站、巴士的实时到站时间、乘车，以及走到教室。你会得到一个答案：“9:01 前出发 · 在 PGP 搭 9:06 的 R2 · 9:16 到，早 14 分钟”。

一个答案，就在主屏幕上
• 小组件显示下一节课什么时候出发。点它上面的按钮，不用打开应用就能看附近的巴士，或去收藏地点最快的方式。
• 另一个小组件“附近的巴士”显示离你最近的车站的下一班巴士。空间足够时，旁边还会显示马路对面或下一个最近的车站。
• 整段行程一眼看完，画得像巴士的路线图：走路、用颜色标出的巴士，还有几点到达。
• 会在你需要出发前 5 分钟提醒你。
• 要迟到时，它会告诉你，并给出最快的走法。
• 如果你要搭的那班车在那个站、那个时间经常很挤，它会建议早一班。
• 如果有巴士经过你要去的地方附近，它会让你在那里下车，步行过去。如果更远的车站能让你更早到，它会带你去那个车站。

它会跟着你的行程
• 巴士开走后，如果你的位置显示你在车上，terminus 会显示下一站和你什么时候到。
• 错过了车，它会立刻告诉你接下来怎么去。
• 不去的话，把它从今天的列表里滑掉，所有设备同步。

校园里哪里都能去
• 搜索任何建筑、车站或教室。你最近查过的五个地点会保留自己的标签；最新的一个会出现在小组件的按钮上。
• 收藏：选一个车站、建筑或教室就能保存。你上课用到的车站排在最前面。
• 附近：你周围各个车站的所有巴士，实时显示，马路两边的车站都有。
• 车站：任何车站即将到站的车，有对面车站的可以切换过去看，以及一条线路的巴士现在开到哪里。
• 地图：校园街道地图上，每条路线用自己的颜色显示。选一条线路就能看它的巴士实时移动；点车站看即将到站的车。看过一次后离线也能用。

它会学习，但先问你
• 总是赶不上去某节课的车？它会提议那节课早一班出发。
• 每周都跳过某节课？它会提议停止那节课的提醒。
你不同意就什么都不会改变，每个选择都可以撤销。

还有
• 今天：你的课、每节课什么时候出发，以及回家的行程。
• 支持英文和简体中文。
• 可以配合 terminus 的 Mac 菜单栏应用和网站使用，iPhone 也可以。添加邮箱后，它们都显示同一段行程。

你的隐私
• 不用注册：应用会自己创建一个账户。添加邮箱是可选的，只有想在其他设备上使用 terminus、发送反馈或报告答案不对时才需要。
• 只有在你使用应用或点小组件按钮时，才会用位置找附近的车站、在地图上显示你的位置。terminus 不保存你的坐标。
• 没有广告、没有追踪、没有分析 SDK。
• 可以在设置里下载 terminus 随你的账户保存的数据。可以在设置里删除你的账户和所有数据（添加邮箱后在账户页面删除），或只清除行程记录。

terminus 是独立开发的应用，并非由新加坡国立大学（NUS）制作、认可，也与其没有关联。校园巴士时间来自 NUS 公开的校园巴士数据，公共巴士时间来自 LTA DataMall。
```

## Screenshots

Upload in this order. English in `screenshots/`, Chinese in `screenshots/zh/`, all 1080×1920 (Play allows up to 2:1 for the whole image). The captures are the Pixel 10 Pro emulator's own 1280×2856 screen, never resized (`wm size` and `wm density` left alone), so the phone in each slide has a real phone's shape. If its status bar is short, the emulator has no camera cutout: enable `com.android.internal.emulation.pixel_10_pro` and `com.android.systemui.emulation.pixel_10_pro` (`_fold` on the fold) with `adb shell cmd overlay enable`.

Each is framed: the capture from `captures/en` or `captures/zh` in a phone under a two-line headline. The five are one picture cut in five, so they read as a set side by side: the app's sky going from dawn to night along it, its hills, city and road running through, a shuttle crossing two of the joins, the second with the setting sun behind Marina Bay Sands. The home screen's capture is rebuilt from the two widgets and the bottom row of icons (moved down) on a wallpaper of the app's dusk, with the status bar and gesture bar redrawn; the date, the other row of apps and the search bar are left out. The other four captures are used as they are. The words are in `frame.mjs` (`SLIDES`), English and Chinese. After retaking a capture, or changing the words, run `node apps/android/store/frame.mjs` (or `node apps/android/store/frame.mjs 3-map` for one) on a Mac: it draws with headless Chromium (Playwright's download, or Google Chrome, or `CHROME`) and the system's PingFang SC for the Chinese.

1. `1-leave-by.png` "Know when to leave for class": when to leave for the next class, counting down under the morning sky, and the trip below: the walk, then the bus in its colour.
2. `2-widget.png` "Your buses, on the home screen": two widgets on the home screen: the next bus with its buttons, and Buses near you below it (4×2) with the two nearest stops side by side.
3. `3-map.png` "Every bus, live on the map": the campus map with A1 picked: its line, its three buses and its stops, with the street map and "National University of Singapore" underneath.
4. `4-buses.png` "What's coming at your stop": the Stops tab with two pinned stops, COM 3 showing: each service's next three buses, live (a timetable guess marked "~"), and every line below.
5. `5-on-the-bus.png` "With you all the way": on the bus, with how far along the ride you are, the next stop and the arrival.

How the captures were taken (28 December 2026, a debug build of the code after 3.12.2): the dev stub started with the clock at 9:26 and a class at 10:00 (`STUB_NOW=2026-10-09T01:26:00Z CLASS_IN_MIN=34`), then held still with `/__stub/freeze` and moved with `/__stub/at`. Use an emulator no other session is driving (an AVD of your own from the same Pixel 10 Pro image). The emulator's clock set to the stub's time (`adb shell cmd alarm set-time`) before signing in and again just before each capture, since it runs on while the stub's is frozen; the app keeps the server's clock offset from its last answer, so after moving the phone's clock, launch it twice before trusting the countdown; the status bar cleaned with SystemUI demo mode and its clock set to the stub's. Demo mode doesn't hide notification icons on Android 17: snooze each one instead (`adb shell cmd notification list`, then `adb shell "cmd notification snooze --for 86400000 '<key>'"`, quoted for the device's shell; the shield is the "no screen lock" safety notification). The phone was placed a short walk north of PGP (1.2927, 103.7803, as in the iPhone set) with test location providers (`adb shell appops set com.android.shell android:mock_location allow`, then `cmd location providers add-test-provider`, `set-test-provider-enabled` and `set-test-provider-location` for each of `gps`, `network` and `fused`; with `gps` alone the app keeps an older fix), since `adb emu geo fix` stops working once the clock has been moved. From 1.29375, 103.7811 the trip is the P from KR MRT, not the R2 from PGP. The app is a debug build with `-PapiBase=http://localhost:8787` and `adb reverse tcp:8787 tcp:8787`, signed in as the stub's test account (Sign in, `you@u.nus.edu`, then the code the stub prints); the Chinese set uses `adb shell cmd locale set-app-locales sh.rcn.terminus --locales zh-CN`, which also switches the app's answers to Chinese. Gboard types pinyin while the app is in Chinese, so sign in before switching.

- **The map** needs the street map, fonts and icons in `dev/map/`: [get them](../../../docs/guides/development.md#screenshots) first (the fonts include the Chinese ones). The campus's name hides under a bus that stops on it: move the clock a minute or two (`/__stub/at`) until the middle of campus is clear.
- **The widgets:** open the Nearby tab once, then add Next bus + favourites and Buses near you (both 4×2) from the launcher's widget picker. `frame.mjs` cuts the widgets and the bottom row of icons out of the capture at fixed places (`HOME`), so measure them again if the layout moves. Set the clock to 9:26 and tap both refresh buttons just before the capture: the widgets draw "Now" from the phone's clock. The refresh waits for a new fix, so send the test location again after the tap. `frame.mjs` redraws the status bar with 9:26.
- **On the bus** is only assumed where the phone is: step the clock through the bus's departure a few minutes at a time, with the phone at the stop until it leaves, then along its route (PGP, then Opp HSSML and Opp NUSS for the R2). A bigger jump, or a phone left at home, gives "If you missed it" instead.
- The stub remembers the day's trip, so restart it (and sign in again) before going back to an earlier time.

## Tablet screenshots

Store presence → Main store listing → Tablet assets, and the same in the zh-CN translation. Four slides in each slot, in this order, framed by `node apps/android/store/frame-large.mjs` (`tablet` or `fold` for one set) from the captures in `captures/tablet/` and `captures/fold/`, in the phone set's style: the device under a headline, the four one picture going from dawn to night. The scenery of all three sets is one painter, `panoramaScript` in `frame.mjs`: each set gives it its size, its scale, the boxes its stars keep clear of, and where its towers, trees and day shuttle go, so a change to it redraws every set. Each slide is laid out in CSS pixels at 3/4 of its size and drawn at a device scale factor of 4/3, so the captures keep their detail. These captures aren't in git (`captures/` is ignored, and only the phone's were added), so on a clone without them the script draws nothing and lists the files it needs.

- **10-inch:** `screenshots/tablet/` (and `zh/`), 2560×1440. Pixel Tablet emulator, landscape, its own 2560×1600 screen.
- **7-inch:** `screenshots/fold/` (and `zh/`), 1440×2560. Pixel 10 Pro Fold emulator, open, its own 2076×2152 inner screen.

1. `1-leave-by.png` "Know when to leave for class": Now in two panes, the trip beside Today.
2. `2-map.png` "Every bus, live on the map": A1 picked. On the tablet, LT 27's sheet floats in the corner with the A1 row marked.
3. `3-stops.png` "What's coming at your stop": Stops with COM 3 and PGP pinned, PGP open in the detail pane.
4. `4-line.png` "Every bus along its line": A1's line in the detail pane, its buses between the stops.

The captures (28 December 2026, from the same build) were taken as the phone's were: the stub at 9:26 with the class at 10:00, frozen, the device's clock and test location providers set to match, demo mode on and the safety notification snoozed, in English and then with `set-app-locales zh-CN`. The stub sends the account's saved language, which beats the app's locale: for the Chinese set also pick 中文 in Settings, under Language and time, then clear the stub's cache with `/__stub/at`. With the stub on a port other than 8787, `adb reverse` that port too, or the map stays grey. A second device signs in to the stub's test account only after the stub is restarted (it sends one code per email), so take one device's set fully, then restart the stub for the other. On the fold, the map hides stop names at the zoom that fits campus.

## Category and contact

- Category: Travel and local. Tag: Bus.
- Email: support@terminus.run.
- Website: https://terminus.run
- Privacy policy: https://terminus.run/privacy

## Content and policy answers

- **Ads:** no.
- **App access:** everything works without special access. Reviewer note:
  "No sign-in needed: a fresh install makes its own account. Setup asks where you live and for a NUSMods timetable link; any public NUSMods share link works, or tap "I'll do this later" (or "Skip setup"). Bus times are live for NUS campus shuttles in Singapore time. Public buses are off until turned on in Settings and use LTA DataMall. Location is optional. 'Add your email' is optional. On the phone it only unlocks sending feedback and reporting a wrong answer, so that we can reply."
- **Advertising ID:** no. The app doesn't declare `AD_ID`.
- **Target audience:** 18 and over (university students). Not designed for children.
- **Exact alarms:** `SCHEDULE_EXACT_ALARM` needs no declaration. The user allows it under "Alarms & reminders".
- **Location:** `ACCESS_FINE_LOCATION` and `ACCESS_COARSE_LOCATION` only, never `ACCESS_BACKGROUND_LOCATION`. Every use starts from something the user does (the app open, a tap on the widget or the live notification), so it's while-in-use access, and the location foreground service runs only after such a tap. No background location declaration is needed. The foreground service one below is, and so is Location permissions, which asks why precise location is needed: Search nearby and Navigation, since stops are 50 to 200 m apart.
- **Account deletion URL:** https://terminus.run/privacy/policy/#s6 (section "Your controls"): an account with an email is deleted from https://terminus.run/account; one without is deleted in the app (Settings → Delete account), and is deleted anyway 60 days after it was last used.
- **Data safety:** as given in Play Console:
  - Location: precise, collected, ephemeral, optional, App functionality.
  - Email: optional; Account management and App functionality.
  - User IDs, app interactions and user-generated content: required.
  - Device IDs: the push token, device name and app version.
  - Crash logs and diagnostics: optional; Analytics.
  - Nothing is shared. Data is encrypted in transit, and deletion is available.

## Foreground service declarations

Play Console → App content → Foreground service permissions. Two permissions need one: `FOREGROUND_SERVICE_SPECIAL_USE` and `FOREGROUND_SERVICE_LOCATION`. `shortService` (the widget's buttons) has no permission and needs none. The videos are in `build/play/` (not in the repo): upload them to YouTube as unlisted, or to Drive with link sharing, and paste the links.

**Special use** (`LiveService`, the live notification):

- Description: "During a campus bus trip the user is taking, an ongoing notification shows when to leave, the bus to catch and a live countdown, and on the bus where to get off and when. It runs only while the user has turned on 'Live trip notifications', from the time to leave until the user arrives, and stops itself after. None of the typed foreground service types fit a transit countdown: it is not media, navigation of a route the user is following turn by turn, or data sync."
- Impact if deferred or stopped: "The countdown and the bus to catch would be out of date by the time the user looks, and they would miss the bus the notification is telling them to catch."
- Video: `build/play/fgs-live-notification.mp4`.

**Location** (`WidgetModeService`):

- Description: "Tapping Nearby or a place on the home screen widget, or refresh on the Buses near you widget, takes one location fix to show the buses near the user or the quickest way from where they are. It starts only from the user's tap, and the app never requests background location."
- Impact if deferred or stopped: "A widget tap would show buses near the user's home instead of where they are."
- Video: `build/play/fgs-location.mp4`.

## Before the first upload: app signing

Play App Signing re-signs apps with its own key unless told otherwise, and an APK signed with another key can't update the one already installed. People who installed terminus from the website or GitHub would have to uninstall it (losing an email-less setup) to move to Play. So when Play Console first asks how to sign, choose **Use your existing app signing key** ("Export and upload a key from Java keystore"), and upload the release key (`TERMINUS_KEYSTORE` in `~/.gradle/gradle.properties`) with Google's PEPK tool. This can't be changed after the first upload.
