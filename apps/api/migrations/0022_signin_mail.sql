-- Sign-in emails by UTC day and share: 'known' (the website's form, an address
-- with an account), 'new' (the form, any other address), and 'app-known' and
-- 'app' (the same two for an app's sign-in). `sent` holds a share to its day's
-- cap; `refused` counts the emails turned away and `failed` those that could not
-- be sent, each with its last time. No address is kept.
CREATE TABLE IF NOT EXISTS signin_mail (
  day        TEXT NOT NULL,
  share      TEXT NOT NULL,
  sent       INTEGER NOT NULL DEFAULT 0,
  refused    INTEGER NOT NULL DEFAULT 0,
  refused_at INTEGER,
  failed     INTEGER NOT NULL DEFAULT 0,
  failed_at  INTEGER,
  PRIMARY KEY (day, share)
);
