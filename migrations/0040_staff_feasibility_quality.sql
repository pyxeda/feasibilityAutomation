-- Legacy outcomes remain intact. A NULL rating uses the published staff default.
ALTER TABLE completed_feasibilities ADD COLUMN staff_quality TEXT
 CHECK (staff_quality IS NULL OR staff_quality IN ('good','poor','failed','weak'));
