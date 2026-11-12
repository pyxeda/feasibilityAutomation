CREATE TABLE IF NOT EXISTS feasibility_runs(id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'uploading', config TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, result TEXT, error TEXT);
CREATE INDEX IF NOT EXISTS feasibility_owner_created ON feasibility_runs(owner,created_at DESC);
CREATE TABLE IF NOT EXISTS feasibility_events(run_id TEXT NOT NULL REFERENCES feasibility_runs(id), sequence INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(run_id,sequence));
CREATE TABLE IF NOT EXISTS production_tests(id TEXT PRIMARY KEY, actor TEXT NOT NULL, created_at TEXT NOT NULL, result TEXT NOT NULL);
