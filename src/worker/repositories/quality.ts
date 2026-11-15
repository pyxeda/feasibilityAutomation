// Large results live in R2; the persisted holdout event still supplies the measured score.
export const measuredAccuracy="COALESCE(json_extract(r.result,'$.holdoutMetrics.accuracy'),(SELECT json_extract(e.payload,'$.metrics.accuracy') FROM feasibility_events e WHERE e.run_id=r.id AND json_extract(e.payload,'$.event')='holdout_metrics' ORDER BY e.sequence DESC LIMIT 1))";
