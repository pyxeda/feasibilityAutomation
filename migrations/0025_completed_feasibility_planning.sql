ALTER TABLE completed_feasibilities ADD COLUMN planning_json TEXT
 CHECK (planning_json IS NULL OR (json_valid(planning_json) AND json_type(planning_json)='object'));
