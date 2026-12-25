-- How often the website's sign-in form was used, by minute (Unix time / 60),
-- whatever the address and whatever came of it: what its `busy` goes by. Kept
-- a few minutes; no address.
CREATE TABLE IF NOT EXISTS form_asks (
  minute INTEGER PRIMARY KEY,
  n      INTEGER NOT NULL
);
