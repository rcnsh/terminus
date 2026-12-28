# Make browser requests name their account

A session cookie belongs to the browser, but a page shows one account.
A page left open could act on whichever account another tab had signed
in to since. A check on each dangerous route leaves the next route
added unguarded by default.

A request signed in by the cookie that changes anything must say which
account it is for, and is refused when that is not the cookie's account.
The website says it on every request, so a new route or button is
covered without doing anything. App tokens and API keys belong to one
account and say nothing.

Reads and the emailed sign-in forms may go unnamed: a page asks for
them before it knows who is signed in, or there is no page at all.
The data export is the exception among reads: it must name its account.
It is followed as a link, so it can do so in the address (`?account=`)
instead of the header.
A page loaded before this rule cannot change anything until it reloads.

## Alternatives

- A token per tab would break a tab when the same account signs in
  again in another.
- Asking who is signed in each time a tab is shown again leaves a gap
  between the answer and the press.

[Tested against every operation in the API document](../../apps/api/test/openapi.test.js).
