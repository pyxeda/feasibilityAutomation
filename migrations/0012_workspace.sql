PRAGMA defer_foreign_keys = ON;
CREATE TABLE dataset_projects_next (
 id TEXT PRIMARY KEY, catalog_dataset_id TEXT, name TEXT NOT NULL, subject_area TEXT NOT NULL,
 source_provider TEXT NOT NULL CHECK(source_provider IN ('kaggle','huggingface','zip','upload')), source_repository TEXT NOT NULL,
 source_spec TEXT NOT NULL, fetch_limits TEXT NOT NULL, analysis_config TEXT NOT NULL,
 quality_threshold REAL NOT NULL DEFAULT 0.8 CHECK(quality_threshold>=0 AND quality_threshold<=1),
 stage TEXT NOT NULL DEFAULT 'discovered' CHECK(stage IN ('discovered','fetch_queued','fetching','fetched','analysis_queued','analyzing','completed','failed')),
 feasibility TEXT NOT NULL DEFAULT 'unknown' CHECK(feasibility IN ('unknown','good','poor')),
 assigned_to TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, fetched_at TEXT, analyzed_at TEXT, updated_at TEXT NOT NULL, current_run_id TEXT, dataset_key TEXT, error TEXT,
 archived_at TEXT, archived_by TEXT, interest_id TEXT
);
INSERT INTO dataset_projects_next SELECT *,NULL,NULL,NULL FROM dataset_projects;
-- Rebuild dependent tables with their rows intact so foreign-key enforcement stays enabled.
CREATE TABLE saved_project_audit AS SELECT * FROM project_audit;
CREATE TABLE saved_feasibility_runs AS SELECT * FROM feasibility_runs;
CREATE TABLE saved_feasibility_events AS SELECT * FROM feasibility_events;
DROP TABLE feasibility_events;
DROP TABLE feasibility_runs;
DROP TABLE project_audit;
DROP TABLE dataset_projects;
ALTER TABLE dataset_projects_next RENAME TO dataset_projects;
CREATE TABLE project_audit(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES dataset_projects(id),actor TEXT NOT NULL,action TEXT NOT NULL,details TEXT NOT NULL,created_at TEXT NOT NULL);
INSERT INTO project_audit SELECT * FROM saved_project_audit;
DROP TABLE saved_project_audit;
CREATE INDEX project_audit_project_time ON project_audit(project_id,created_at);
CREATE TABLE feasibility_runs(id TEXT PRIMARY KEY,owner TEXT NOT NULL,name TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'uploading',config TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,result TEXT,error TEXT,project_id TEXT REFERENCES dataset_projects(id),job_kind TEXT NOT NULL DEFAULT 'analysis',input_spec TEXT);
INSERT INTO feasibility_runs SELECT * FROM saved_feasibility_runs;
DROP TABLE saved_feasibility_runs;
CREATE INDEX feasibility_owner_created ON feasibility_runs(owner,created_at DESC);
CREATE INDEX feasibility_runs_project ON feasibility_runs(project_id,created_at);
CREATE TABLE feasibility_events(run_id TEXT NOT NULL REFERENCES feasibility_runs(id),sequence INTEGER NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(run_id,sequence));
INSERT INTO feasibility_events SELECT * FROM saved_feasibility_events;
DROP TABLE saved_feasibility_events;
CREATE INDEX dataset_projects_filters ON dataset_projects(subject_area,stage,feasibility,fetched_at);
CREATE INDEX dataset_projects_archive ON dataset_projects(archived_at,created_at,id);
ALTER TABLE feasibility_runs ADD COLUMN auto_analyze INTEGER NOT NULL DEFAULT 0;
ALTER TABLE feasibility_runs ADD COLUMN parent_run_id TEXT;
ALTER TABLE feasibility_runs ADD COLUMN dispatch_attempts INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX feasibility_parent ON feasibility_runs(parent_run_id) WHERE parent_run_id IS NOT NULL;
CREATE INDEX feasibility_pending ON feasibility_runs(status,created_at);
CREATE TABLE workspace_settings(id TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('source','interest','rule')),name TEXT NOT NULL,config TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
INSERT INTO workspace_settings VALUES('kaggle','source','Kaggle','{"kind":"search","provider":"kaggle","enabled":true}',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'));
INSERT INTO workspace_settings VALUES('huggingface','source','Hugging Face','{"kind":"search","provider":"huggingface","enabled":true}',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'));
CREATE TABLE dataset_snapshots(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES dataset_projects(id),run_id TEXT NOT NULL UNIQUE,dataset_key TEXT NOT NULL,created_at TEXT NOT NULL,bytes INTEGER,checksum TEXT,provenance TEXT NOT NULL DEFAULT '{}');
CREATE TABLE source_registry(source_key TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES dataset_projects(id));
CREATE TABLE workspace_activity(id INTEGER PRIMARY KEY AUTOINCREMENT,entity_id TEXT NOT NULL,project_id TEXT,actor TEXT NOT NULL,action TEXT NOT NULL,status TEXT NOT NULL,details TEXT NOT NULL,created_at TEXT NOT NULL,event_key TEXT UNIQUE);
CREATE INDEX workspace_activity_time ON workspace_activity(created_at DESC,id DESC);
CREATE TRIGGER project_activity AFTER INSERT ON project_audit BEGIN
 INSERT INTO workspace_activity(entity_id,project_id,actor,action,status,details,created_at,event_key) VALUES(NEW.project_id,NEW.project_id,NEW.actor,NEW.action,CASE WHEN NEW.action LIKE '%failed%' THEN 'failed' WHEN NEW.action IN ('fetching','analyzing') THEN 'running' WHEN NEW.action LIKE '%queued%' THEN 'queued' ELSE 'completed' END,NEW.details,NEW.created_at,NEW.id);
END;
INSERT INTO workspace_activity(entity_id,project_id,actor,action,status,details,created_at,event_key) SELECT project_id,project_id,actor,action,CASE WHEN action LIKE '%failed%' THEN 'failed' ELSE 'completed' END,details,created_at,id FROM project_audit;
CREATE TABLE fetch_batches(id TEXT PRIMARY KEY,actor TEXT NOT NULL,config TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'running',cursor INTEGER NOT NULL DEFAULT 0,searches INTEGER NOT NULL DEFAULT 0,reason TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,rule_execution_id TEXT);
CREATE TABLE batch_items(id TEXT PRIMARY KEY,batch_id TEXT NOT NULL REFERENCES fetch_batches(id),project_id TEXT NOT NULL REFERENCES dataset_projects(id),run_id TEXT NOT NULL UNIQUE,status TEXT NOT NULL DEFAULT 'queued',created_at TEXT NOT NULL);
CREATE INDEX batch_items_batch ON batch_items(batch_id,status);
CREATE TABLE discovery_cursors(id TEXT PRIMARY KEY,cursor TEXT,exhausted INTEGER NOT NULL DEFAULT 0,candidates TEXT NOT NULL DEFAULT '[]',updated_at TEXT NOT NULL);
CREATE TABLE automation_executions(id TEXT PRIMARY KEY,rule_id TEXT NOT NULL,local_date TEXT NOT NULL,actor TEXT NOT NULL,plan TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(rule_id,local_date));
CREATE TABLE workspace_locks(id TEXT PRIMARY KEY,token TEXT NOT NULL,expires_at INTEGER NOT NULL);
CREATE TABLE api_requests(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,result TEXT NOT NULL,created_at TEXT NOT NULL);

INSERT OR IGNORE INTO source_registry(source_key,project_id) SELECT json_array(source_provider,source_repository,COALESCE(json_extract(source_spec,'$.revision'),'main'),COALESCE(json_extract(source_spec,'$.subset'),'')),id FROM dataset_projects ORDER BY created_at,id;
