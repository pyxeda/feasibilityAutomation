ALTER TABLE dataset_projects ADD COLUMN mentor_workflow INTEGER NOT NULL DEFAULT 0 CHECK(mentor_workflow IN (0,1));
ALTER TABLE dataset_projects ADD COLUMN mentor_accepted_run_id TEXT;
CREATE TABLE mentor_idea_revisions (
 run_id TEXT PRIMARY KEY REFERENCES feasibility_runs(id),
 project_id TEXT NOT NULL REFERENCES dataset_projects(id),
 previous_run_id TEXT NOT NULL REFERENCES feasibility_runs(id),
 comment TEXT NOT NULL CHECK(length(trim(comment)) BETWEEN 10 AND 3000),
 actor TEXT NOT NULL,
 created_at TEXT NOT NULL
);
CREATE INDEX mentor_idea_revisions_project ON mentor_idea_revisions(project_id,created_at DESC,run_id);
