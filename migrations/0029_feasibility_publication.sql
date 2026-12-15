ALTER TABLE completed_feasibilities ADD COLUMN submitted_at TEXT;
CREATE TABLE feasibility_publication (
 project_id TEXT PRIMARY KEY REFERENCES completed_feasibilities(id),
 submission_date TEXT, tie_basis TEXT, calculated_expiry TEXT, effective_expiry TEXT,
 override_expiry TEXT, override_reason TEXT NOT NULL DEFAULT '',
 evidence TEXT NOT NULL DEFAULT '', model_json TEXT, staff_json TEXT,
 model_venue TEXT, staff_venue TEXT
);
CREATE INDEX feasibility_publication_expiry ON feasibility_publication(effective_expiry);
CREATE TABLE feasibility_tie_audit (
 id INTEGER PRIMARY KEY, project_id TEXT NOT NULL REFERENCES completed_feasibilities(id),
 actor TEXT NOT NULL, created_at TEXT NOT NULL, old_override TEXT, new_override TEXT,
 calculated_expiry TEXT, reason TEXT NOT NULL
);
CREATE INDEX feasibility_tie_history ON feasibility_tie_audit(project_id,id DESC);
