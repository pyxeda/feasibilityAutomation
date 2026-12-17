-- Separate lane: publication jobs never become technical runs or consume their slots.
CREATE TABLE workshop_experiment_jobs (
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES dataset_projects(id), source_run_id TEXT NOT NULL REFERENCES feasibility_runs(id),
 snapshot_key TEXT NOT NULL, archive_sha256 TEXT NOT NULL CHECK(length(archive_sha256)=64),
 manifest_sha256 TEXT NOT NULL CHECK(length(manifest_sha256)=64),
 recipe TEXT NOT NULL CHECK(recipe IN ('paired-image-robustness-v1')),
 status TEXT NOT NULL CHECK(status IN ('queued','running','completed','blocked','failed','superseded')),
 attempts INTEGER NOT NULL DEFAULT 0, lease_token TEXT, lease_until TEXT, finished_at TEXT,
 result_sha256 TEXT, result_key TEXT, message TEXT,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 UNIQUE(project_id,source_run_id,recipe,archive_sha256,manifest_sha256)
);
CREATE INDEX workshop_experiment_job_status ON workshop_experiment_jobs(status,created_at,id);

CREATE TABLE workshop_experiment_requests (
 project_id TEXT NOT NULL REFERENCES dataset_projects(id), source_run_id TEXT NOT NULL REFERENCES feasibility_runs(id),
 snapshot_key TEXT NOT NULL, requested_by TEXT NOT NULL, requested_at TEXT NOT NULL,
 PRIMARY KEY(project_id,source_run_id,snapshot_key)
);
