-- unused is 1 for a session made by a pairing code or a restore ticket until
-- its first request. Nobody is known to hold its key: the reply that carried it
-- may have been lost. It holds a place among a setup's devices, but does not
-- keep the setup, and goes a day after it was made. sessions.restored_with is
-- no longer cleared by that request; unused says whether it still matters.
ALTER TABLE sessions ADD COLUMN unused INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS sessions_unused ON sessions(created) WHERE unused = 1;
