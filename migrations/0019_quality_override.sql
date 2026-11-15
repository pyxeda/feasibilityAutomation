-- Manual acceptance is scoped to one completed analysis; measured results stay immutable.
ALTER TABLE dataset_projects ADD COLUMN quality_override TEXT;
