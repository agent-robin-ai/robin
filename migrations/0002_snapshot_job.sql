-- Workflow instance ID of the last snapshot build, so the console can show its progress.
ALTER TABLE repos ADD COLUMN snapshot_job TEXT;
