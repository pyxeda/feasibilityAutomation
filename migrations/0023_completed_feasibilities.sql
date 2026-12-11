CREATE TABLE completed_feasibilities (
  id TEXT PRIMARY KEY,
  project_code TEXT NOT NULL COLLATE NOCASE UNIQUE,
  title TEXT NOT NULL,
  modality TEXT NOT NULL,
  domain TEXT NOT NULL,
  report_url TEXT NOT NULL,
  dataset_url TEXT NOT NULL,
  summary TEXT NOT NULL,
  owner TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  student_name TEXT,
  assigned_by TEXT,
  assigned_at TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  CHECK ((student_name IS NULL AND assigned_by IS NULL AND assigned_at IS NULL) OR
         (student_name IS NOT NULL AND assigned_by IS NOT NULL AND assigned_at IS NOT NULL))
);
CREATE INDEX completed_feasibilities_order ON completed_feasibilities(created_at DESC,id);
CREATE TABLE feasibility_library_notices (
  project_id TEXT NOT NULL REFERENCES completed_feasibilities(id),
  recipient TEXT NOT NULL,
  created_at TEXT NOT NULL,
  read_at TEXT,
  PRIMARY KEY (recipient,project_id)
);
CREATE INDEX feasibility_library_notice_order ON feasibility_library_notices(recipient,created_at DESC);
