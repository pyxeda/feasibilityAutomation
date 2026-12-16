CREATE TABLE workshop_publication_rerun_audit (
 batch_id TEXT NOT NULL,
 project_id TEXT NOT NULL,
 run_id TEXT NOT NULL,
 saved_at TEXT NOT NULL,
 previous_review_json TEXT CHECK(previous_review_json IS NULL OR json_valid(previous_review_json)),
 PRIMARY KEY(batch_id,project_id,run_id)
);
