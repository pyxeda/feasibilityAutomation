ALTER TABLE feasibility_runs ADD COLUMN execution_mode TEXT NOT NULL DEFAULT 'pool' CHECK(execution_mode IN ('pool','dedicated'));
CREATE INDEX runs_execution_pending ON feasibility_runs(status,execution_mode,trainer_slot,created_at);
