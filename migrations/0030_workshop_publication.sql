CREATE TABLE workshop_publication_reviews (
 project_id TEXT NOT NULL REFERENCES dataset_projects(id),
 run_id TEXT NOT NULL,
 status TEXT NOT NULL CHECK (status IN ('queued','running','promising','poor','needs_review')),
 attempts INTEGER NOT NULL DEFAULT 0,
 lease_token TEXT,
 lease_until TEXT,
 next_attempt TEXT,
 requested_by TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 result_json TEXT CHECK (result_json IS NULL OR json_valid(result_json)),
 PRIMARY KEY(project_id,run_id)
);
CREATE INDEX workshop_publication_queue ON workshop_publication_reviews(status,next_attempt,updated_at);
