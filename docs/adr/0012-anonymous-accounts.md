# An app starts with an anonymous account; an email is optional

The server needs an account to keep a profile, plan trips and send pushes, but an app shouldn't need an email before it's useful. So a new install gets an account with no email (POST /api/auth/anon), deleted after 60 days unused (24d70888). Adding an email later is approved from the email. If the address already has an account, the setups are kept, moved or merged as the user chooses.

Setup's first screen appears at the tap and the account is created behind it, still only at the tap: someone who only looks at the welcome screen gets no account. What they choose before the reply is held on the device and saved once the account exists. If it can't be created they stay where they are, with their choices and a "Try again". The apps carry a copy of the campus list for this, checked against the server as soon as there is an account.
