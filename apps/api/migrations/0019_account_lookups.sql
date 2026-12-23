-- Deleting an account looks for its pairing codes (the foreign key does, and
-- so does signing out everywhere) and for the sign-ins its anonymous account
-- asked for. Neither column had an index, so each read its whole table.
CREATE INDEX IF NOT EXISTS pair_codes_user ON pair_codes(user_id);
CREATE INDEX IF NOT EXISTS login_requests_anon ON login_requests(anon_user_id) WHERE anon_user_id IS NOT NULL;
