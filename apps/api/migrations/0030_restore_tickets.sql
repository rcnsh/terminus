-- A phone restored from a backup rejoins its setup with a ticket the old phone
-- asked for. restore_hash is the hash of the ticket this session gave out.
-- restored_with is the hash of the ticket this session was made with, until its
-- first request: a session never used is one whose reply was lost.
ALTER TABLE sessions ADD COLUMN restore_hash TEXT;
ALTER TABLE sessions ADD COLUMN restored_with TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS sessions_restore ON sessions(restore_hash) WHERE restore_hash IS NOT NULL;
