CREATE TABLE feasibility_project_ids (
 serial INTEGER PRIMARY KEY AUTOINCREMENT,
 code TEXT COLLATE NOCASE UNIQUE,
 allocation TEXT UNIQUE,
 reserved_by TEXT NOT NULL,
 created_at TEXT NOT NULL,
 study_id TEXT UNIQUE,
 run_id TEXT UNIQUE REFERENCES feasibility_runs(id)
);
INSERT INTO feasibility_project_ids(code,reserved_by,created_at,study_id)
 SELECT project_code,owner,created_at,id FROM completed_feasibilities;
CREATE TRIGGER feasibility_generate_project_code AFTER INSERT ON feasibility_project_ids
 WHEN NEW.code IS NULL BEGIN
 UPDATE feasibility_project_ids SET code=printf('PRJ-%06d',NEW.serial)||
 CASE WHEN EXISTS(SELECT 1 FROM feasibility_project_ids WHERE code=printf('PRJ-%06d',NEW.serial))
 THEN '-'||upper(hex(randomblob(8))) ELSE '' END WHERE serial=NEW.serial;
END;
CREATE TRIGGER feasibility_block_reused_study_code BEFORE INSERT ON completed_feasibilities
 WHEN EXISTS(SELECT 1 FROM feasibility_project_ids WHERE code=NEW.project_code AND
 ((run_id IS NOT NULL AND reserved_by<>lower(NEW.owner)) OR (study_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM completed_feasibilities WHERE project_code=NEW.project_code))))
 BEGIN SELECT RAISE(ABORT,'Project ID is already allocated'); END;
CREATE TRIGGER feasibility_register_study_code AFTER INSERT ON completed_feasibilities BEGIN
 INSERT INTO feasibility_project_ids(code,reserved_by,created_at,study_id)
 VALUES(NEW.project_code,NEW.owner,NEW.created_at,NEW.id)
 ON CONFLICT(code) DO UPDATE SET study_id=excluded.study_id WHERE feasibility_project_ids.study_id IS NULL;
END;
CREATE TRIGGER feasibility_project_code_no_change BEFORE UPDATE OF project_code ON completed_feasibilities
 WHEN OLD.project_code != NEW.project_code BEGIN SELECT RAISE(ABORT,'Project ID is permanent'); END;
CREATE TRIGGER feasibility_registry_no_delete BEFORE DELETE ON feasibility_project_ids
 BEGIN SELECT RAISE(ABORT,'Project IDs cannot be reused'); END;
CREATE TRIGGER feasibility_registry_stable BEFORE UPDATE ON feasibility_project_ids
 WHEN (OLD.code IS NOT NULL AND OLD.code IS NOT NEW.code)
  OR (OLD.study_id IS NOT NULL AND OLD.study_id IS NOT NEW.study_id) OR (OLD.run_id IS NOT NULL AND OLD.run_id IS NOT NEW.run_id)
 BEGIN SELECT RAISE(ABORT,'Project ID is permanent'); END;
ALTER TABLE completed_feasibilities ADD COLUMN keywords TEXT NOT NULL DEFAULT '';
ALTER TABLE completed_feasibilities ADD COLUMN resource_links TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(resource_links) AND json_type(resource_links)='array');
CREATE TABLE feasibility_study_comments (
 id TEXT PRIMARY KEY,
 project_id TEXT NOT NULL REFERENCES completed_feasibilities(id),
 author TEXT NOT NULL,
 body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 1200),
 created_at TEXT NOT NULL
);
CREATE INDEX feasibility_study_comments_recent ON feasibility_study_comments(project_id,created_at DESC,id);
ALTER TABLE feasibility_email_outbox ADD COLUMN approved_text TEXT;

CREATE TABLE feasibility_uploaded_reports (
 project_id TEXT PRIMARY KEY REFERENCES completed_feasibilities(id),
 filename TEXT NOT NULL CHECK(length(filename) BETWEEN 1 AND 100),
 content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 16000)
);

-- Native reports keep their existing private/run access. A good result gets a
-- durable cross-reference, not an automatically shared library record.
CREATE VIEW feasibility_successful_native_reports AS
 SELECT x.id,x.owner,x.created_at FROM (
 SELECT f.id,f.owner,f.created_at,
 CASE WHEN json_type(f.result,'$.holdoutMetrics.accuracy') IN ('integer','real')
      THEN json_extract(f.result,'$.holdoutMetrics.accuracy')
      ELSE (SELECT json_extract(payload,'$.metrics.accuracy') FROM feasibility_events
            WHERE run_id=f.id AND json_extract(payload,'$.event')='holdout_metrics' ORDER BY sequence DESC LIMIT 1)
 END accuracy,
 COALESCE(json_extract(f.input_spec,'$.qualityThreshold'),0.8) threshold
 FROM feasibility_runs f WHERE f.status='completed' AND f.job_kind='analysis' AND json_valid(f.result)
 AND (f.input_spec IS NULL OR json_valid(f.input_spec))
 ) x WHERE typeof(x.accuracy) IN ('integer','real') AND typeof(x.threshold) IN ('integer','real')
 AND x.threshold BETWEEN 0 AND 1 AND x.accuracy BETWEEN x.threshold AND 1;
INSERT INTO feasibility_project_ids(reserved_by,created_at,run_id)
 SELECT lower(owner),created_at,id FROM feasibility_successful_native_reports ORDER BY created_at,id;
CREATE TRIGGER feasibility_register_native_report AFTER UPDATE OF status,result ON feasibility_runs
 WHEN NEW.status='completed' AND NEW.job_kind='analysis' BEGIN
 INSERT INTO feasibility_project_ids(reserved_by,created_at,run_id)
 SELECT lower(owner),created_at,id FROM feasibility_successful_native_reports
 WHERE id=NEW.id AND NOT EXISTS(SELECT 1 FROM feasibility_project_ids WHERE run_id=NEW.id);
END;
