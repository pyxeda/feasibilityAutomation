-- Reviewed handoffs are advisory and do not alter staff submissions or assignments.
CREATE TABLE workshop_staff_handoffs (
 study_id TEXT PRIMARY KEY REFERENCES completed_feasibilities(id),
 reviewed_title TEXT NOT NULL,
 reviewed_report_url TEXT NOT NULL,
 question TEXT NOT NULL,
 first_step TEXT NOT NULL,
 evidence TEXT NOT NULL,
 dataset_url TEXT NOT NULL,
 workshop_name TEXT NOT NULL,
 workshop_cfp TEXT NOT NULL,
 workshop_deadline TEXT NOT NULL,
 reviewed_at TEXT NOT NULL
);
