CREATE TABLE dataset_discussion_turns (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 project_id TEXT NOT NULL REFERENCES dataset_projects(id),
 actor TEXT NOT NULL,
 request_key TEXT NOT NULL,
 question TEXT NOT NULL,
 answer TEXT NOT NULL,
 model TEXT NOT NULL,
 context_run_id TEXT,
 created_at TEXT NOT NULL,
 UNIQUE(project_id,actor,request_key)
);
CREATE INDEX discussion_project_time ON dataset_discussion_turns(project_id,id);
