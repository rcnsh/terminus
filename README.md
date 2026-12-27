<a href="https://terminus.run">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/banner-dark.webp">
    <img alt="terminus: never run for a bus again. Your NUS timetable in, one answer out: which shuttle, from which stop, and when to leave. Every client stands on the live campus map, with the D2 line and its buses running back to the horizon under the sky: the Android widget on your home screen (leave by 9:39 AM, walk to PGP, R2 to UTown), the Mac menu bar app (leave by 9:41, catch the 9:45 D2 at PGP) and the web app on a phone (when to leave, live)." src="docs/readme/banner-light.webp" width="100%">
  </picture>
</a>

<p align="center">
  <a href="https://terminus.run/download/android"><img alt="Get it for Android" src="https://img.shields.io/badge/Get_it_for-Android-fb923c?style=for-the-badge&logo=android&logoColor=white&labelColor=1c1917"></a>
  <a href="https://terminus.run/download/mac"><img alt="Download for Mac" src="https://img.shields.io/badge/Download_for-Mac-fb923c?style=for-the-badge&logo=apple&logoColor=white&labelColor=1c1917"></a>
  <a href="https://terminus.run/account"><img alt="Open on the web" src="https://img.shields.io/badge/Open_on_the-web-fb923c?style=for-the-badge&logo=googlechrome&logoColor=white&labelColor=1c1917"></a>
</p>

<p align="center">
  <sub>Free · Android 12+ · macOS 14+ on Apple silicon · <a href="https://terminus.run">terminus.run</a> · <a href="https://terminus.run/docs">API docs</a></sub>
</p>

<br>

terminus reads your NUSMods timetable and answers one question: **which bus do I
catch, and will I make it?** It knows teaching weeks and holidays, picks the stop
on the right side of the road, and says when walking is faster. On your home
screen and on the web, under a sky that follows the hour, and in your menu bar.

How it was built, and why it runs on one Cloudflare Worker:
[Building terminus](https://rcn.sh/blog/building-terminus).

## On your phone, your Mac and the web

The same answer on your home screen, in your menu bar and on the web, in light or dark.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/clients-dark.webp">
  <img alt="Four cards. On the web: Now in the web app, under the daytime sky, says when to leave for GEA1000 at UTown, walking 5 minutes to PGP and riding the R2 for 10; the app in any browser, with your trip drawn as a line, added to your home screen like an app, with notifications when it's time to leave. On your home screen: the Android widget says leave by 9:39 AM, with the trip as a line from you to PGP to UTown and buttons for favourites; it keeps itself up to date, with a live notification when it's time to go. In your menu bar: the Mac app says leave by 9:41 for CS2030 at 10:00, catch the 9:45 D2 at PGP; click for the whole trip, your favourites, or anywhere else on campus. Every stop's buses: the Stops tab with COM 3 and PGP pinned, COM 3's next buses live, and every service below; pin a stop or search any stop or service, on Android, iPhone and the web." src="docs/readme/clients-light.webp" width="100%">
</picture>

## What it knows

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/knows-dark.webp">
  <img alt="Three cards. Follows your timetable: import from NUSMods once a semester; the week before the next one starts, it reminds you. It knows teaching weeks, recess, exams and public holidays, and sends you home in long gaps. Leave at the right time: the latest bus that still gets you there, walks along campus paths at your pace, and a bus earlier when yours is usually busy. The right side of the road: the stop going your way, even when the one across the road is closer. Inside your hall, only the stops you can walk to. Or check any stop with one tap." src="docs/readme/knows-light.webp" width="100%">
</picture>

### And a map of campus

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/assets/shots/map-dark.webp">
  <img alt="The campus map with D2 picked: its purple line and stops over a street map of NUS, three buses on it, and the other services faded behind." src="apps/web/public/assets/shots/map-light.webp" width="100%">
</picture>

On Android, the web and the Mac (in a window of its own): every bus route in its colour, on a quiet street map. Tap a service to see its line and its buses moving live; tap a bus for where it's going and the stops ahead; tap a stop for what's coming and a way to go there. It works offline after the first look.

## Set up in two minutes

**On Android:** install the app and tap **Get started**. It asks where you live, for your NUSMods timetable (paste the share link, or tap Share in NUSMods and pick terminus) and about alerts. Change your walking pace in Settings. No account or email needed; add an email later in Settings to keep your setup and use it on other devices.

**On the web or a Mac:**

1. **Sign in** at [terminus.run/account](https://terminus.run/account) with a code or link sent to your email, no password needed. Or choose **Use terminus in this browser only** and skip the email.
2. **Import** your NUSMods share link and pick your home stop.
3. **Install** the Mac menu bar app and sign in with the same email: approve it from the link we email you, on any device, by choosing the number the Mac shows. Or pair it with a code from the account page or the Android app's Settings, or choose **Use terminus without an email** to keep its setup on that Mac.

It updates through the day and goes quiet in the evening. The Android and web apps have five tabs: **Now** (the card and your places), **Nearby** (every bus at the stops around you), **Stops** (your pinned stops, any stop's buses live, and each service's line), **Map** and **Settings**. The Mac's menu bar shows your next trip, Nearby and your places, with Map and Settings in their own windows.

<details>
<summary><b>Installing outside the app stores</b></summary>
<br>

- **Android:** open the downloaded file and allow your browser to install apps when asked. Play Protect may ask you to confirm, since it isn't from the Play Store.
- **Mac:** open the disk image and drag terminus to Applications.

</details>

## How it fits together

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/diagram-dark.webp">
  <img alt="The Cloudflare Worker combines live shuttle and public bus arrivals with a timetable, calendar and campus map. It sends one trip card to Android, iPhone and Apple Watch, Mac and the web." src="docs/readme/diagram-light.webp" width="100%">
</picture>

The Worker picks the trip and sends every client the same card. The apps
count down to the times on it. [Follow a trip](docs/architecture.md) or
[browse the maintainer guides](docs/README.md).

## Quickstart

Run the site with fake buses and a test account. You need Node 24, pnpm
(the version in `package.json`) and Python 3 for the tests.

```sh
pnpm install
pnpm check
pnpm lint
node apps/api/scripts/dev/dev-stub.mjs
```

Open [localhost:8787](http://localhost:8787) and sign in as `you@u.nus.edu`
with the code printed in the terminal. No feed keys needed.
[Stub options and screenshots](docs/guides/development.md) ·
[Contributing](.github/CONTRIBUTING.md)

## Clients

[Web](apps/web/README.md) · [Android](apps/android/README.md) ·
[Mac](apps/macos/README.md) · [iPhone and Apple Watch](apps/ios/README.md)
· [Worker](apps/api/README.md)

The iPhone app has passed App Review but isn't public yet. The final
build goes back for review before release.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/loc-dark.webp">
  <img alt="The code, counted by pnpm loc: the API, the website, the Android, Mac and iPhone apps, and the scripts and CI, drawn as stops along a shuttle line as long as each part's share of the lines, with each part's count beneath; and the share of each language." src="docs/readme/loc-light.webp" width="100%">
</picture>

<br>

<p align="center">
  <sub>An independent student project, not affiliated with NUS. Shuttle times come from NUS's shuttle feed, public bus times from LTA DataMall.<br>
  Use terminus in line with the <a href="https://nus.edu.sg/registrar/docs/info/registration-guides/aup-form.pdf">NUS Acceptable Use Policy for IT Resources</a>.<br>
  Walking routes, bus route lines and the street map use map data © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, the street map through <a href="https://protomaps.com">Protomaps</a>. <a href="LICENSE">MIT licensed</a>.</sub>
</p>
