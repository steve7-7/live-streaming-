ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user';
UPDATE users SET role = 'admin' WHERE id = 'me';
ALTER TABLE reports ADD COLUMN reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE reports ADD COLUMN reviewed_at TEXT;
ALTER TABLE reports ADD COLUMN resolution_note TEXT;
CREATE INDEX IF NOT EXISTS reports_reporter_created_idx ON reports(reporter_id, created_at);
