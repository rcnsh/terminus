-- Set once a device's account without an email has been joined to the one this
-- session is signed in to: which setup was kept ('account' or 'device'), a colon,
-- and a one-way hash of the device's old token. So the same answer sent again,
-- after its reply was lost, gets the reply again.
ALTER TABLE sessions ADD COLUMN joined TEXT;
