-- Key/value settings from onboarding. Secret values are AES-GCM encrypted (see src/settings.ts).
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE repos (
  name TEXT PRIMARY KEY,           -- owner/repo
  base_branch TEXT NOT NULL DEFAULT 'main',
  setup_command TEXT NOT NULL DEFAULT '',
  slack_channels TEXT NOT NULL DEFAULT '[]', -- JSON array of Slack channel IDs mapped to this repo
  linear_teams TEXT NOT NULL DEFAULT '[]',   -- JSON array of Linear team keys mapped to this repo
  snapshot TEXT,                   -- boat.dev saved snapshot name
  snapshot_at TEXT
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,             -- TaskAgent name (dedup key)
  title TEXT NOT NULL,
  source TEXT NOT NULL,            -- slack | linear
  kind TEXT NOT NULL,              -- alert | mention
  status TEXT NOT NULL,
  repo TEXT,
  pr_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX tasks_updated ON tasks (updated_at DESC);

-- A reply in any thread of a task must reach that task, even when the dedup key is an alert fingerprint.
CREATE TABLE threads (thread_id TEXT PRIMARY KEY, task_id TEXT NOT NULL);
