# Shared fixtures

What the API answers and what every client is held to, in one place: the
API's tests write or check them, and the website's, Android's, the Mac's and
the iPhone's tests read them, so a change in one shows up in all.

- `answers/`: golden answers (`UPDATE_GOLDEN=1 pnpm test` rewrites them);
  `answers/zh/` the Chinese, checked word for word.
- `kept-3.12/`: answers as the 3.12.0 server gave them, which a phone or
  Mac still has saved when it updates. Never regenerated.
- `offline-day.json`: what each app shows offline from a kept day plan
  (`kept-3.12/day.json`).
- `live-activity.json`: the iPhone Live Activity's state the server pushes
  for each golden answer under way, which the app's own must equal
  (`apns.test.js` writes it with `UPDATE_GOLDEN=1`).
- `search.json`: the destination search's ranking rules and cases, which
  the website's `search.js` and the apps' searches are all held to.
- `home-stops.json`: the home stop search: each stop's full and short name,
  which two stand together and what each search finds, on every client.
- `visible-area.json`: where the map moves to keep a stop or a bus's whole
  line in the part the sheet and controls leave clear, which the website,
  Android and the Apple apps must all work out alike.
- `setup/`: what the apps ship so setup can draw before the server answers:
  `/api/campus` in both languages, its `ETag`s, and a new account's profile.
  Written by `node apps/api/scripts/data/setup_files.mjs`, never by hand;
  `setup-files.test.js` fails when they are out of date.

The API's own fixtures (feed captures, the migrations' hashes) are in
[apps/api/test/fixtures](../apps/api/test/fixtures).
