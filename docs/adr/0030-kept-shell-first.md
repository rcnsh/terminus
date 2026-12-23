# The web app opens from a complete kept shell, and updates behind it

Supersedes the network-first half of ADR 0021. Every launch of the installed app waited for the network before it drew anything, though all its files were on the phone. Measured on 23 December 2026 with `scripts/perf/web.mjs` (10 runs each, old and new builds in one sitting), from opening `/app/` to a card on screen, median and p90:

| | Network first | Kept shell first |
| --- | --- | --- |
| Relaunch, slow 4G | 738 / 749 ms, 30 requests | 45 / 56 ms, none |
| Relaunch, Wi-Fi | 166 / 176 ms, 30 requests | 44 / 45 ms, none |
| Relaunch to a fresh card, slow 4G | 910 / 929 ms | 732 / 742 ms |

ADR 0021 refused this for two reasons: an update would show one load late, and a new page could meet an old script. The first is accepted. The second is designed out:

- **A shell is one set.** A deploy hashes every file of the shell (`SHELL_HASHES`, from `scripts/deploy/shell.mjs`), and the Worker writes the hashes and an id made from them into `/sw.js`. So changing any file changes `/sw.js`, which is what makes a browser install an update. Nobody bumps a version by hand.
- **It installs whole or not at all.** The service worker checks each file against its hash before it keeps any, taking unchanged ones from the shell it has. Cloudflare rewrites pages on their way (the analytics tag, the beta's mark), so `/app/` is checked by the id the Worker puts in `x-terminus-shell` instead. One file that is missing, wrong or from another deploy fails the install: the old shell stays, and the browser tries again at the next launch.
- **A page keeps the shell it opened with.** The worker notes which shell each launch got, and gives that page's later requests, its lazy tabs included, from the same one. The note is written inside the launch's own event, which a browser waits for before a new worker takes over. An old shell is deleted once no page uses it. Two pages have no note and are treated as the current shell's: one opened by 3.12's worker, which asked the network and so already runs this deploy's files when its `/app/app.js` is this deploy's; and someone's very first visit, where a deploy landing between the page and `/sw.js` gives that one page the newer lazy tabs, as the network would with no worker at all.
- **A broken deploy strands nobody.** The browser fetches `/sw.js` itself on every navigation, whatever the page's scripts do, so the next deploy replaces a shell that installs but doesn't work.

`/sw.js` therefore goes through the Worker, one small request per launch (a 304 unless something was deployed).

The loading-times sender (`/assets/send-timings.js`) stays outside the shell, so nobody downloads it while the operator's switch is off. A kept page therefore runs the newest sender; if the two ever disagree the page catches it and that launch sends nothing.

Signed out, the Worker's redirect from `/app/` to the sign-in page has to come first, or the app would flash up. Signing out, or a 401, leaves a mark; while it's there a launch asks the server, for at most a second.

Rejected: serving each file's copy and refreshing it alone (the one-line change), which mixes deploys; hashed file names and an import map, which strain ADR 0009 and still wait for the page (532 ms in the audit's prototype); and reloading an open page when an update lands, which loses what is on screen.
