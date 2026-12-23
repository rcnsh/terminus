-- Today's trip record of each account, copied here by its Trip object after
-- every change, so an answer reads it with the session instead of waiting
-- for the object to wake. The newest date, then the highest rev, wins.
CREATE TABLE IF NOT EXISTS trip_days (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  date    TEXT NOT NULL,
  rev     INTEGER NOT NULL,
  day     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS trip_days_date ON trip_days(date);
