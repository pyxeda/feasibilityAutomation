CREATE TABLE dataset_extension_ideas (
 run_id TEXT NOT NULL REFERENCES feasibility_runs(id),
 generator_version INTEGER NOT NULL,
 project_id TEXT NOT NULL REFERENCES dataset_projects(id),
 ideas TEXT NOT NULL,
 created_at TEXT NOT NULL,
 PRIMARY KEY(run_id,generator_version)
);
CREATE INDEX dataset_extension_ideas_project ON dataset_extension_ideas(project_id,run_id);
CREATE INDEX dataset_snapshots_key ON dataset_snapshots(project_id,dataset_key);
INSERT OR IGNORE INTO workspace_settings(id,kind,name,config,created_at,updated_at) VALUES
('zenodo','source','Zenodo','{"kind":"search","provider":"zenodo","enabled":true}',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('uci','source','UCI Machine Learning Repository','{"kind":"search","provider":"uci","enabled":true}',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'));
