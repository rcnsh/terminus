# Hold no email addresses

An account is a random id with a setup behind it. Nobody can add an email
address or sign in with one. An app or a browser starts an account of its
own, and another device joins it with a pairing code. This supersedes
[0020](0020-browser-sign-in-folds-anonymous.md) and
[0038](0038-sign-in-emails-in-shares.md), and the email half of
[0012](0012-anonymous-accounts.md).

terminus should not hold riders' email addresses. An address is the only
thing in the database that names a person, and terminus needs none to
answer which bus to catch. Proving one also took codes, links, approvals,
mail allowances and alerts, all of which had to be kept safe.

The setup stays on the server. Reminders, Live Activities and changes
shared between devices all need it there while the phone is locked.

It takes effect with 4.0.0, which launches on 11 January 2027 with empty
databases, so no account has to be moved.

## Accepted risks

- Someone holding a rider's unlocked phone can pair a device of their own
  and keep seeing the setup. Devices lists it and can remove it.
- A rider tricked into redeeming a stranger's code joins the stranger's
  setup, and what they save there is the stranger's to read.

A rider who loses every device loses the setup. It takes a minute or two
to make again.

## Alternatives

- **Email as an option.** Most of the code and all of the duty of care
  stay, for the few who would add one.
- **The setup on the device only.** Nothing could be sent to a locked
  phone, and two devices would drift apart.
- **A permanent recovery code.** It is a password riders did not choose
  and would keep in a screenshot. Anyone who found it would have the
  account for good, where a pairing code lasts ten minutes.

Implemented in [accounts](../internals/accounts.md). A
[test](../../apps/api/test/route-policy.test.js) holds that nothing answers
where email sign-in was. [Rollout and rollback](../operations/deployment.md#removal-of-email-sign-in)
