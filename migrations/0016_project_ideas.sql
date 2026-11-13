CREATE TABLE dataset_project_ideas (
 run_id TEXT PRIMARY KEY REFERENCES feasibility_runs(id),
 project_id TEXT NOT NULL REFERENCES dataset_projects(id),
 generator_version INTEGER NOT NULL,
 ideas TEXT NOT NULL,
 created_at TEXT NOT NULL
);
CREATE INDEX dataset_project_ideas_project ON dataset_project_ideas(project_id,created_at);
