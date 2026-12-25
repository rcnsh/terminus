-- The sign-in emails asked for in the last hour, from the website's form and the
-- apps, so that one a minute and ten an hour hold for requests arriving
-- together. `address` is a one-way hash of the address as typed and `inbox` of
-- the inbox it reaches, whatever its plus-tag. A row counts against its address
-- for the hour, and against its inbox until `inbox_until`: half a minute while
-- the email is being sent, an hour once the mail service has taken it, and not
-- at all if none went. `again` is when the next may go.
CREATE TABLE IF NOT EXISTS inbox_mail (
  id          TEXT PRIMARY KEY,
  address     TEXT NOT NULL,
  inbox       TEXT NOT NULL,
  inbox_until INTEGER NOT NULL,
  at          INTEGER NOT NULL,
  again       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS inbox_mail_inbox ON inbox_mail(inbox, inbox_until);
CREATE INDEX IF NOT EXISTS inbox_mail_address ON inbox_mail(address, at);
CREATE INDEX IF NOT EXISTS inbox_mail_at ON inbox_mail(at);
