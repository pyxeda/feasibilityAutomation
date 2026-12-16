-- A null status means no reliable pitch history has been recorded.
ALTER TABLE dataset_projects ADD COLUMN pitch_status TEXT CHECK (pitch_status IN ('never_pitched','awaiting_decision','not_selected'));
ALTER TABLE completed_feasibilities ADD COLUMN pitch_status TEXT CHECK (pitch_status IN ('never_pitched','awaiting_decision','not_selected'));
