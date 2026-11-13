ALTER TABLE feasibility_runs ADD COLUMN trainer_slot TEXT;
ALTER TABLE feasibility_runs ADD COLUMN trainer_claimed_at TEXT;
CREATE INDEX runs_pool_pending ON feasibility_runs(status,trainer_slot,created_at);
ALTER TABLE feasibility_runs ADD COLUMN finished_at TEXT;
UPDATE feasibility_runs SET finished_at=updated_at WHERE status IN ('completed','failed');
CREATE INDEX runs_finished_at ON feasibility_runs(finished_at,status);
