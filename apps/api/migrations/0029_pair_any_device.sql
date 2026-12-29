-- Any device can make a pairing code and any device can redeem one.
--
-- pair_codes.maker is the session that made the code, so the joining device can
-- be told whose it is, and a code goes with its maker's session.
ALTER TABLE pair_codes ADD COLUMN maker TEXT REFERENCES sessions(token_hash) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS pair_codes_maker ON pair_codes(maker) WHERE maker IS NOT NULL;

-- sessions.phone is set for an Apple Watch only: the session of the iPhone that
-- paired it. However that session ends, its watches end with it. This replaces
-- sessions.paired, which nothing reads or writes any more.
ALTER TABLE sessions ADD COLUMN phone TEXT REFERENCES sessions(token_hash) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS sessions_phone ON sessions(phone) WHERE phone IS NOT NULL;

-- sessions.replaces is the session a browser had before it paired, ended once
-- the browser is seen to hold the new one. NULL from then on.
ALTER TABLE sessions ADD COLUMN replaces TEXT;
CREATE INDEX IF NOT EXISTS sessions_replaces ON sessions(replaces) WHERE replaces IS NOT NULL;
