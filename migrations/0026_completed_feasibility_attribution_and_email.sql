ALTER TABLE completed_feasibilities ADD COLUMN performed_by TEXT NOT NULL DEFAULT '';
ALTER TABLE completed_feasibilities ADD COLUMN tie_months REAL CHECK(tie_months IS NULL OR tie_months BETWEEN 0.1 AND 120);

CREATE TABLE feasibility_email_outbox (
 project_id TEXT NOT NULL REFERENCES completed_feasibilities(id),
 recipient TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sending','accepted','failed','uncertain')),
 attempts INTEGER NOT NULL DEFAULT 0,
 next_attempt_at TEXT NOT NULL,
 touched_at TEXT NOT NULL,
 PRIMARY KEY(project_id,recipient)
);
CREATE INDEX feasibility_email_due ON feasibility_email_outbox(state,next_attempt_at);
