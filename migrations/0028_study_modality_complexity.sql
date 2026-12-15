-- Existing modality values remain intact; NULL uses the original single value.
ALTER TABLE completed_feasibilities ADD COLUMN modalities_json TEXT
  CHECK (modalities_json IS NULL OR (json_valid(modalities_json) AND json_type(modalities_json) = 'array' AND json_array_length(modalities_json) BETWEEN 1 AND 9));
ALTER TABLE completed_feasibilities ADD COLUMN complexity TEXT
  CHECK (complexity IS NULL OR complexity IN ('Low','Medium','High'));
