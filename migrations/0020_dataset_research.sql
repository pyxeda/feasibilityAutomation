CREATE TABLE dataset_research (
 run_id TEXT NOT NULL REFERENCES feasibility_runs(id),
 version INTEGER NOT NULL,
 project_id TEXT NOT NULL REFERENCES dataset_projects(id),
 status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','completed','failed')),
 attempts INTEGER NOT NULL DEFAULT 0,
 lease_token TEXT,
 lease_until TEXT,
 retry_at TEXT,
 report TEXT,
 error TEXT,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 PRIMARY KEY(run_id,version)
);
CREATE INDEX dataset_research_pending ON dataset_research(status,retry_at,created_at);
