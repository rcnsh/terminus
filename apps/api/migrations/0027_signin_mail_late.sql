-- How many of a day's `failed` sign-in emails were never handed to the mail
-- service, because the database or the rate limiter took so long over the claim
-- on the inbox that it could have ended before the send did.
ALTER TABLE signin_mail ADD COLUMN late INTEGER NOT NULL DEFAULT 0;
