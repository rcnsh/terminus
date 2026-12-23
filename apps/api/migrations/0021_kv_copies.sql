-- A copy of the KV settings an account's request waits for, so a new isolate
-- reads them with the session instead of from KV's far copy. KV stays where
-- they are set. `value` is KV's text, NULL when KV has no such key; `checked`
-- is when KV was last asked, and a copy checked too long ago isn't used.
CREATE TABLE IF NOT EXISTS kv_copies (
  key     TEXT PRIMARY KEY,
  value   TEXT,
  checked INTEGER NOT NULL
);
