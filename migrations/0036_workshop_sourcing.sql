CREATE TABLE workshop_sourcing_candidates (
 canonical_key TEXT PRIMARY KEY,
 interest_id TEXT NOT NULL REFERENCES workspace_settings(id),
 title TEXT NOT NULL,
 source_url TEXT NOT NULL,
 reference_url TEXT NOT NULL,
 license TEXT NOT NULL,
 grouping TEXT NOT NULL,
 research_question TEXT NOT NULL,
 modality TEXT NOT NULL,
 phase TEXT NOT NULL CHECK(phase IN ('source_check','dataset_preflight','needs_adapter','ready_to_queue','running','measured','blocked')),
 note TEXT NOT NULL,
 project_id TEXT REFERENCES dataset_projects(id),
 created_at TEXT NOT NULL
);
CREATE INDEX workshop_sourcing_interest ON workshop_sourcing_candidates(interest_id,phase,title);
