-- The emailed code's hash sits with its link, so a guess is checked and counted
-- in one step. Links stored before this have none: their link still works.
ALTER TABLE magic_links ADD COLUMN code_hash TEXT;

-- Wrong codes by UTC day and address (a one-way hash of it), for the day's
-- limit. The row with an empty address counts the guesses made while no code
-- was waiting, so that a guess costs the same work either way.
CREATE TABLE IF NOT EXISTS wrong_codes (
  day     TEXT NOT NULL,
  address TEXT NOT NULL,
  n       INTEGER NOT NULL,
  PRIMARY KEY (day, address)
);
