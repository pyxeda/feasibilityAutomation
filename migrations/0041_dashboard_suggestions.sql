-- Suggestions are separate from assignments, and existing assignments are unchanged.
ALTER TABLE dataset_projects ADD COLUMN suggested_to TEXT;
ALTER TABLE completed_feasibilities ADD COLUMN suggested_to TEXT;
