ALTER TABLE completed_feasibilities ADD COLUMN outcome TEXT NOT NULL DEFAULT 'not_assessed'
 CHECK (outcome IN ('successful','unsuccessful','not_assessed'));
