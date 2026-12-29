CREATE TABLE clean_start (
  deployed INTEGER PRIMARY KEY CONSTRAINT reset_riders_before_deploy CHECK (deployed = 1)
);

INSERT INTO clean_start (deployed)
SELECT 0 WHERE EXISTS (SELECT 1 FROM users)
            OR EXISTS (SELECT 1 FROM sessions)
            OR EXISTS (SELECT 1 FROM profiles)
            OR EXISTS (SELECT 1 FROM api_keys)
            OR EXISTS (SELECT 1 FROM pair_codes)
            OR EXISTS (SELECT 1 FROM feedback)
            OR EXISTS (SELECT 1 FROM trip_days)
            OR EXISTS (SELECT 1 FROM trip_prefs)
            OR EXISTS (SELECT 1 FROM trip_outcomes);
