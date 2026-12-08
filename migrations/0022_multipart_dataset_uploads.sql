CREATE TABLE feasibility_multipart_uploads (
  run_id TEXT PRIMARY KEY REFERENCES feasibility_runs(id),
  upload_id TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 1 AND 524288000),
  state TEXT NOT NULL CHECK(state IN ('active','completing','aborting')),
  created_at TEXT NOT NULL
);
