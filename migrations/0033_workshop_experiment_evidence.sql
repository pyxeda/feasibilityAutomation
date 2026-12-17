-- Publication feasibility is independent of the source technical run and its verdict.
CREATE TABLE workshop_experiment_evidence (
 project_id TEXT NOT NULL REFERENCES dataset_projects(id),
 run_id TEXT NOT NULL REFERENCES feasibility_runs(id),
 dataset_key TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('inconclusive','failed','ready')),
 evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),
 evidence_sha256 TEXT NOT NULL CHECK(length(evidence_sha256)=64),
 created_at TEXT NOT NULL,
 PRIMARY KEY(project_id,run_id,evidence_sha256)
);
CREATE INDEX workshop_experiment_current ON workshop_experiment_evidence(project_id,run_id,dataset_key,created_at DESC,evidence_sha256 DESC);
CREATE TABLE workshop_provenance_corrections (
 project_id TEXT NOT NULL REFERENCES dataset_projects(id),
 run_id TEXT NOT NULL REFERENCES feasibility_runs(id),
 dataset_key TEXT NOT NULL,
 source_provider TEXT NOT NULL,
 source_repository TEXT NOT NULL,
 original_source_url TEXT NOT NULL,
 versioned_card_url TEXT NOT NULL,
 reason TEXT NOT NULL,
 verified_at TEXT NOT NULL,
 PRIMARY KEY(project_id,run_id,dataset_key)
);
