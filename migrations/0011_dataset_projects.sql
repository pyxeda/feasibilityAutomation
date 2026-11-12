CREATE TABLE dataset_projects (
 id TEXT PRIMARY KEY, catalog_dataset_id TEXT, name TEXT NOT NULL, subject_area TEXT NOT NULL,
 source_provider TEXT NOT NULL CHECK(source_provider IN ('kaggle','huggingface')), source_repository TEXT NOT NULL,
 source_spec TEXT NOT NULL, fetch_limits TEXT NOT NULL, analysis_config TEXT NOT NULL,
 quality_threshold REAL NOT NULL DEFAULT 0.8 CHECK(quality_threshold>=0 AND quality_threshold<=1),
 stage TEXT NOT NULL DEFAULT 'discovered' CHECK(stage IN ('discovered','fetch_queued','fetching','fetched','analysis_queued','analyzing','completed','failed')),
 feasibility TEXT NOT NULL DEFAULT 'unknown' CHECK(feasibility IN ('unknown','good','poor')),
 assigned_to TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, fetched_at TEXT, analyzed_at TEXT, updated_at TEXT NOT NULL, current_run_id TEXT, dataset_key TEXT, error TEXT
);
CREATE INDEX dataset_projects_filters ON dataset_projects(subject_area,stage,feasibility,fetched_at);
CREATE TABLE app_users(email TEXT PRIMARY KEY,display_name TEXT NOT NULL,last_seen TEXT NOT NULL);
CREATE TABLE project_audit(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES dataset_projects(id),actor TEXT NOT NULL,action TEXT NOT NULL,details TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE INDEX project_audit_project_time ON project_audit(project_id,created_at);
ALTER TABLE feasibility_runs ADD COLUMN project_id TEXT REFERENCES dataset_projects(id);
ALTER TABLE feasibility_runs ADD COLUMN job_kind TEXT NOT NULL DEFAULT 'analysis';
ALTER TABLE feasibility_runs ADD COLUMN input_spec TEXT;
CREATE INDEX feasibility_runs_project ON feasibility_runs(project_id,created_at);
