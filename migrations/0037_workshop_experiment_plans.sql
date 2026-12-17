-- A plan is frozen before a research executor can measure a job. It does not
-- modify technical feasibility, source data, existing evidence or assignments.
CREATE TABLE workshop_experiment_plans (
 job_id TEXT PRIMARY KEY REFERENCES workshop_experiment_jobs(id),
 project_id TEXT NOT NULL REFERENCES dataset_projects(id),
 source_run_id TEXT NOT NULL REFERENCES feasibility_runs(id),
 snapshot_key TEXT NOT NULL,
 source_provider TEXT NOT NULL,
 source_repository TEXT NOT NULL,
 archive_sha256 TEXT NOT NULL CHECK(length(archive_sha256)=64),
 manifest_sha256 TEXT NOT NULL CHECK(length(manifest_sha256)=64),
 recipe TEXT NOT NULL CHECK(recipe IN ('paired-image-robustness-v1')),
 plan_json TEXT NOT NULL CHECK(json_valid(plan_json)),
 plan_sha256 TEXT NOT NULL CHECK(length(plan_sha256)=64),
 curator_email TEXT NOT NULL,
 curator_subject TEXT NOT NULL,
 registered_at TEXT NOT NULL
);

ALTER TABLE workshop_experiment_evidence ADD COLUMN source_workshop_job_id TEXT REFERENCES workshop_experiment_jobs(id);
ALTER TABLE workshop_experiment_evidence ADD COLUMN source_workshop_result_sha256 TEXT;
ALTER TABLE workshop_experiment_evidence ADD COLUMN source_workshop_plan_sha256 TEXT;
CREATE UNIQUE INDEX workshop_experiment_one_final_evidence
 ON workshop_experiment_evidence(source_workshop_job_id) WHERE source_workshop_job_id IS NOT NULL;
