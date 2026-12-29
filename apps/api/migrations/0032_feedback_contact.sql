ALTER TABLE feedback ADD COLUMN contact_session TEXT REFERENCES sessions(token_hash) ON DELETE SET NULL;
CREATE INDEX feedback_contact_session ON feedback(contact_session) WHERE contact_session IS NOT NULL;
