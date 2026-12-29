DELETE FROM users
WHERE NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE name = 'clean_start');
