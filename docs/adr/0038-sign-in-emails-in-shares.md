# Sign-in emails come in shares

Anyone can type any address into the website's sign-in form. Each one used to be emailed a code out of one allowance, 30 a minute for everyone, so three addresses asking for made-up mailboxes shut the form for the people who have an account. The apps' sign-in had another 30. Together they could send Cloudflare's 1,000 emails a day, all there are, in 17 minutes. The human check that stopped a script driving the form is gone (ADR 0034).

So the emails are split by what terminus already knows. The form's reply is the same whatever the address is. An app's is too, except while the emails for new people are used up, when a person with an account still gets in: the owner chose that, knowing that it then says who has one.

## What each address gets

`POST /api/auth/login`, from the website's form:

| The address | Email | Reply |
| --- | --- | --- |
| Has an account, with room in the `known` share | the code and link | 200 |
| New, with room in the `new` share | the same code and link | 200 |
| Either, with its share used up | none | 200 |
| On the blocklist, or asked for a moment ago, or ten times this hour | none | 200 |

The 200 also says `busy`: whether emails are being turned away, for everyone. It is worked out from how often the form is used, whatever the address and whatever came of it: more than 30 requests in this minute and the last, for five minutes after, or the day's share for new addresses spent. So it never turns on the address in the request, or on what became of the one before. The form makes no account: that waits until the code or the link proves the address, or, in a browser already using terminus without an email, that account takes the address (ADR 0020).

A new address has to be emailed, because a code sent there is the only proof that it belongs to the person typing it. What the shares hold is how many, and at whose cost.

## The shares

| Share | Who | A minute (`RL_MAIL`) | A UTC day (`signin_mail`) |
| --- | --- | --- | --- |
| `known` | the form, an address with an account | 30 (`mail:global`) | no cap |
| `new` | the form, any other address | 30 (`mail:new`) | 300, 50 on the beta |
| `app` | `/api/auth/app/start`, an address with no account | 30 (`mail:app`) | 300, 50 on the beta |
| `app-known` | `/api/auth/app/start`, an address with an account | 30 (`mail:app-known`) | no cap |

The two sites share Cloudflare's 1,000 a day. With every capped share spent on both, 700 are gone and 300 are left for people with an account. Strangers can be sent 60 emails a minute, as before, and 700 a day, where they could be sent all 1,000. The minute's limits are counted per Cloudflare location; the day's count is a row in D1, checked in the statement that stores the link, so requests arriving together cannot pass it. The inbox is claimed in the same step, by a row that stands for its minute and its hour, so asking many times at once for one inbox sends one email and spends one of a share, not thirty.

The rest is unchanged: 10 requests a minute per address asking (`RL_AUTH`), one email a minute and ten an hour per inbox, the blocklist, 15 minutes and five tries a code, 20 wrong codes a day.

## In an app

`/api/auth/app/start` cannot answer every address alike the way the form does: the app needs a request to wait on, and shows the error it is sent. So it says what happened:

| The address | While there is room | The minute's `app` emails used up | The day's `app` emails used up |
| --- | --- | --- | --- |
| Has an account | 201, emailed | 201, emailed | 201, emailed |
| New | 201, emailed | 429, "try again in a minute" | 429, used up until 08:00, and the two other ways in |

Without this, 300 requests from one address in half an hour closed sign-in in every app until 08:00 (00:00 UTC), for people with an account too. The owner's decision is that neither a rush nor a flood of new addresses may lock out people who already use terminus. Its price is the last two columns: then the route says whether an address has an account. The minute for addresses with an account can be used up too, and then it is they who get the 429 and a new address the 201.

The rest of the time the status, the body, the work and the counting are the same for both (`app-cap.test.js`). What it takes to get to each state is below.

`retry-after` is 1 for the day's 429. Every app, and the website, keeps from every sign-in and pairing route for as long as it says, up to five minutes, and for a minute if it is missing or 0. A true wait would block the two ways in that the sentence offers.

## When emails are being turned away

While `busy`, the reply goes out before anything is decided about the address, and the email is sent behind it. Otherwise the time taken would say whether one was sent. A share cannot be full until the form has been used 30 times, so a request that is refused is always answered this way. A send that fails then is logged and not reported (at other times it is a 502, for a new address and a known one alike). Either way it is counted for the operator and taken off the day's count, unless Cloudflare gave no answer, when the email may have gone. It counts against the address as typed and not against its inbox (the rule below), and can be tried again at once. A rate limiter that fails gets the same 502, because no email went: that says of an address only what a failed send already does, where `busy: true` would make `busy` turn on whether the address was asked for a moment ago or is on the blocklist.

The page then says a code may not come, and offers starting without an email or pairing an app. A sign-in page from before ignores `busy`. The cron tells the operator of a flood, in at most five emails a UTC day: one when the shares together reach 20, and one for each of the four that reaches 20 by itself later.

## When who has an account can be told

These are accepted. Each but the last has a test that says so by name (`account-told.test.js`), so a change that closes or widens one is noticed; the last goes by time.

| State | What it takes to reach it | Then, for each address | Is the person with the account emailed? | Counted for the operator's alert? |
| --- | --- | --- | --- | --- |
| 1. The apps' day for new addresses is spent | 300 emails to made-up addresses, once a day | 1 request to an app's route: only a new address is refused | Yes | Yes |
| 2. The apps' minute for new addresses is spent | 30 such emails, for the rest of that minute | 1 request, the same | Yes | Yes |
| 3. The apps' minute for addresses with an account is spent | 30 accounts of the attacker's own for ten minutes an hour, 180 for all of it; 30 requests a minute. Three are enough for one minute an hour if Cloudflare refuses their addresses, since a failed send need not wait a minute | 1 request to an app's route: only an address with an account is refused | **No** | Yes |
| 4. The website's day or minute for new addresses is spent | As 1 or 2, on the form | 2 requests, the form then an app's route: "a moment ago" only to someone the form emailed, who has an account | Yes, by the form | Yes |
| 5. The website's minute for addresses with an account is spent | As 3, on the form | 2 requests, the same way round: "a moment ago" only to a new address, the one the form emailed | Yes, by the app's route | Yes |
| 6. One email is left of the website's day for new addresses | 299 emails, once a day | 1 request to the form: while the next reply still has `busy: false`, the address before it has an account. It ends at the first that has none | Yes | No |
| 7. The website's minute for new addresses is about to be spent | 30 emails for each try, sent in the same instant as it | 1 request to the form: a refusal is answered sooner than an email is sent, as the reply is not `busy` yet | Yes | Yes |

One IP address may ask ten times a minute, and the beta's day is 50. With 1 and 3 both true, nobody is emailed and the two refusals still differ.

State 3 is the quiet one. A 201 with no email would close it, and would leave the person waiting for an email that never comes: a plain refusal was chosen instead.

State 6 cannot be closed by letting `busy` wait for some number of refusals past the cap. Whatever only new addresses add to has a last step, and the reply after it tells of the address before; past the cap that address would not even be emailed.

States 4 and 5 come from the rule below: if a refusal held its inbox, the form and then an app would say nothing.

## What counts against an inbox

**An inbox's minute and its ten an hour are spent only by emails that were handed to the mail service and not refused by it** (a timeout counts, since it may have gone). **Anything else (a refusal, a limiter error, an abandoned request that never sent, a send the service refused, an address on the blocklist) is counted, if at all, against the address exactly as it was typed, never against the inbox it normalises to.**

Three times a request that emailed nobody held `name@…` for an hour after ten requests for `name+x@…`: refusals, then requests whose sender hung up, then sends Cloudflare refused. Each shut a named person out of the website and the apps with no email and no alert. `inbox-rule.test.js` drives every outcome that sends nothing, for the spellings of one inbox, and then asks for its owner's own address.

So a row of `inbox_mail` keeps a hash of the address and one of the inbox, and until when it counts against the inbox (`inbox_until`):

| What became of the request | Its inbox | Its address, as typed |
| --- | --- | --- |
| Emailed, or no answer from the mail service in 20 s | a minute, and one of ten an hour | the same |
| The mail service refused it, or its claim took over five seconds | nothing | one of ten an hour; may be tried again at once |
| On the blocklist (an app's route; the form keeps no row) | nothing | a minute, and one of ten an hour |
| Its share was full, or the limiter failed | nothing | nothing |
| Stopped before any of these | nothing after half a minute | a minute, and one of ten an hour |

All of this goes by the time read in the line before the claim (`takeEmail`), never by when the request arrived, and nothing on the way there is given a time. A sender decides how long a request's body takes, so requests opened half a minute apart and finished together once each found the inbox free: 60 emails at once (`held-body.test.js`).

While a request is under way it does hold the inbox, or thirty at once would send thirty emails. It is half a minute at most (`UNDECIDED_MS`), and as a rule a few database trips; it ends by itself, so nothing depends on the undo. An email never goes out on a claim that could end first: when more than five seconds have passed since the claim was asked for (`LATEST_SEND_MS`: a slow database or rate limiter), none is sent and the request is answered as for any that could not be (`late-claim.test.js`). Those five, the 20 a send may take (`MAIL_TIMEOUT_MS`) and five to note that it went make the 30. A request whose sender hangs up is carried through all the same (`abandoned.test.js`). Finding that a share for new addresses is full is remembered for five seconds, so it is not each refusal that holds an inbox.

An address no email can be sent to, such as `name+1..x@…`, gets the 400 of any invalid one before anything is claimed (`email-address.test.js`).

Accepted with it:

- An app asked for a spelling on the blocklist, then for another of the same inbox, emails the second at once, where it would tell any other to wait. The form and then an app already told those apart.
- While the mail service refuses emails, or a slow database or rate limiter makes claims take over five seconds, ten requests for someone's exact address keep that address from an email for up to an hour after them, even if all is well again sooner. Those ten are what keeps one dead address from spending a share.
- An email that went, but whose count was then lost (`noteSent`), holds its inbox for the half minute only; its address keeps its own minute and ten. If every such write failed, one inbox could get two emails a minute and 120 an hour. Nobody who asks can cause that, and it is logged.
- One IP address can keep the form's "Sign-in emails are busy" on for everyone by holding back the bodies of ten requests a minute and finishing them all in one, since each is counted in the minute its body arrives; emails still go, and two IP addresses asking ten times a minute do the same without holding anything.

## The attacks considered

- **Finding out who has an account.** The form's status, words and `busy` do not depend on the address, nor does the time while emails are being turned away (`signin-shares.test.js`, `signin-outcomes.test.js`). What is left is the table above.
- **Guessing codes.** Five tries a code and 20 wrong codes a UTC day for an address, the website's and the apps' together, counted in the statement that checks the guess, so guesses arriving together are each counted. A guess gets the same words after the same work with a code waiting, without one, and with the day's wrong codes used up, so guessing does not say whether an address was emailed (`wrong-codes.test.js`). The price is that someone out of guesses is not told so; the words always name the link in the email, which still works.
- **Shutting the form.** A flood of new addresses spends only the `new` share, so it does not stop an email to someone with an account (`signin-shares.test.js`). That is all that is promised: `known` has 30 a minute, and whoever knows 30 addresses with an account can spend it for a minute, one request each. At ten an hour an address, 180 keep it spent. `app-known` is the same in the apps, and neither shuts the other (`app-cap.test.js`). They may be accounts the attacker made: with a domain of its own, 180 take six minutes and 180 of the `new` share. Whatever becomes of its requests, one address takes ten of a share in an hour and no more, unless the share itself refuses it (`inbox-limits.test.js`): a send Cloudflare refuses counts against the address as typed, or one account with a dead mailbox could spend the share for everyone; so does an address on the blocklist, and an email that got no answer. An account is one exact address, so that is ten an account. For a new address it bounds nothing, as anyone can type another. Deleting an account frees its inbox and its address, and making it again takes an email of the `new` share, the price of another account. New people can be shut out of the email for the rest of the UTC day; they can still start without one, and a flood of accounts made that way takes nothing from the emails.
- **Shutting the apps.** A flood of new addresses spends only the `app` share (`app-cap.test.js`). New people can be shut out of the email in an app for the rest of the UTC day, and are told what else they can do.
- **Bombing one inbox.** One a minute and ten in any hour, from the form and the apps together, for requests in turn or all at once, whatever their plus-tags (`inbox-limits.test.js`). Before, 30 at once sent 30.
- **Burning the day's quota.** The caps above, which requests arriving together cannot pass (`signin-shares.test.js`). The shares for people with an account have none, so the 180 accounts above can still burn the 1,000 in about 34 minutes, and 360 in 17. Five are enough over a day.
- **Taking over an account through the email.** The emailed link and code are never tied to whoever asked: the email goes to the browser that types the code or presses the link's button, so someone who opens a link they did not ask for signs in their own browser, and the asker gets nothing (`signin-shares.test.js`). An account planted in a browser under a look-alike cookie name is not read at all (`cookies.test.js`). In a browser that does not enforce `__Host-`, one planted as the real session cookie takes the email, as a browser's own account does, and in the same step its earlier sessions and pairing code end, so the planter keeps no way in (`cookies.test.js`, `added-email.test.js`). Reading the code out to an attacker gives the account away, as with any emailed code.
- **Another site using a visitor's browser.** `/api/auth/login` is refused when `Sec-Fetch-Site` says another site sent it, and takes only JSON (`signin-shares.test.js`). So a page elsewhere cannot spend the shares from its visitors' addresses.
- **Filling the database.** A request that is refused leaves no row of its own (`inbox-limits.test.js`): it adds to the count of the minute's requests and, up to 30 a minute, to the count of refusals. So what is kept grows with the emails sent, not with the requests.

A request for an address on the blocklist still takes one of the apps' minute without an email. Left as it is: skipping it would answer such an address while every other is told to wait. Each spelling can take one a minute and ten an hour, no more than any made-up address can.

## Rejected

- **One share for every address in the apps,** as this first was: nothing is said of an address, and 300 emails lock everyone out.
- **A 201 to a new address past the day's cap, with no email.** It says nothing of an address either, and a new person would wait for an email that never comes, in apps that have no words for it.
- **An account before the email.** The form first made a browser with no account one without an email, in a 15-minute cookie of its own, and emailed a new address only for a browser that had one. It held back no flood: an attacker makes accounts as fast as it asks for emails. And it opened two ways in. A browser refused an account by its own limit (60 a minute) had only addresses with an account emailed, so one address asking alone could tell who has one. And 300 new accounts a minute, which cost no email, stopped every email to a new address without a refusal being counted. It also let an account planted in that cookie take a new person's email, and left an unused account behind each sign-in nobody finished.
- **No email to a new address:** a new person would start first and add the email in Settings. That changes what every new person is shown, says which addresses have an account unless everyone is shown it, and stops no script, which would call the route that adds the email.
