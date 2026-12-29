-- contract: nothing signs in by email, so the tables that held addresses,
-- their hashes and the counts of mail sent to them go. users.email stays,
-- NULL for every new account: rebuilding users is the hazard of 0006.
DROP TABLE IF EXISTS magic_links;
DROP TABLE IF EXISTS login_requests;
DROP TABLE IF EXISTS inbox_mail;
DROP TABLE IF EXISTS wrong_codes;
DROP TABLE IF EXISTS signin_mail;
DROP TABLE IF EXISTS form_asks;
DROP TABLE IF EXISTS blocklist;
