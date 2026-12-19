-- Preserve actual creation and submission records. A legacy anchor is a policy date, not a claimed historical submission.
CREATE TABLE dataset_project_tie (
 project_id TEXT PRIMARY KEY REFERENCES dataset_projects(id) ON DELETE CASCADE,
 anchor_date TEXT NOT NULL,
 anchor_kind TEXT NOT NULL CHECK(anchor_kind IN ('recorded_creation','legacy_policy')),
 recorded_at TEXT NOT NULL,
 basis TEXT CHECK(basis IN ('public_ml','public_ml_hw','merged_ml','merged_ml_hw','custom_data')),
 evidence TEXT,
 CHECK(basis IS NULL OR (evidence IS NOT NULL AND length(trim(evidence))>0))
);
INSERT INTO dataset_project_tie(project_id,anchor_date,anchor_kind,recorded_at)
 SELECT id,'2026-12-18','legacy_policy',strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM dataset_projects;
CREATE TRIGGER dataset_project_tie_on_insert AFTER INSERT ON dataset_projects BEGIN
 INSERT INTO dataset_project_tie(project_id,anchor_date,anchor_kind,recorded_at)
 VALUES(NEW.id,coalesce(date(NEW.created_at),date('now')),'recorded_creation',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TABLE staff_project_legacy_tie (
 project_id TEXT PRIMARY KEY REFERENCES completed_feasibilities(id) ON DELETE CASCADE,
 anchor_date TEXT NOT NULL,
 recorded_at TEXT NOT NULL
);
INSERT INTO staff_project_legacy_tie(project_id,anchor_date,recorded_at)
 SELECT c.id,'2026-12-18',strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM completed_feasibilities c LEFT JOIN feasibility_publication pub ON pub.project_id=c.id
 WHERE nullif(trim(c.submitted_at),'') IS NULL AND nullif(trim(pub.submission_date),'') IS NULL;
