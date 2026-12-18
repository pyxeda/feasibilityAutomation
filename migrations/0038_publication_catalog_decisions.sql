-- Editorial publication decisions are independent of run status, assignment and technical quality.
CREATE TABLE publication_catalog_decisions(
 project_id TEXT PRIMARY KEY REFERENCES dataset_projects(id),
 decision TEXT NOT NULL CHECK(decision IN ('good','weak','failed')),
 reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
 report_url TEXT,
 dataset_url TEXT,
 target_name TEXT,
 target_url TEXT,
 reviewed_at TEXT NOT NULL,
 review_ref TEXT NOT NULL,
 CHECK((decision='good' AND report_url IS NOT NULL AND dataset_url IS NOT NULL AND target_name IS NOT NULL AND target_url IS NOT NULL
       AND report_url GLOB 'https://docs.google.com/document/d/*' AND dataset_url GLOB 'https://drive.google.com/drive/folders/*'
       AND target_url GLOB 'https://*')
    OR (decision!='good' AND report_url IS NULL AND dataset_url IS NULL AND target_name IS NULL AND target_url IS NULL))
);
CREATE INDEX publication_catalog_decisions_state ON publication_catalog_decisions(decision);
