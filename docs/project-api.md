# Shared dataset project API

All `/api/projects` routes require enclosing Cloudflare Access middleware and operate on the shared authorized team workspace. Identities and assignment candidates come from verified app sign-ins, never a client-supplied actor.

`GET /api/projects` supports `subject`, `stage`, `feasibility`, `assigned=yes|no`, `from` and `to` (inclusive UTC fetched dates). It returns `{projects,total,truncated,limit:500}`. `total` is the full filtered count; when `truncated` is true, only the first 500 newest matching projects are returned and the UI must say so and suggest narrower filters. Latest-run status is joined in the list query, not fetched with one database query per project. `GET /operations` aggregates the full database, independent of list limits. Detail responses include the selected run and the latest 200 audit records.

Failed analysis can be retried against existing fetched bytes only when the current linked job is analysis and an immutable dataset key still exists in R2. A failed fetch must be fetched again. Source changes clear the dataset key, fetched/analyzed timestamps and inferred quality. Settings cannot change during a queued/running job; assignments remain independent of stage/quality.

Quality is holdout accuracy compared with the configured threshold, never assignment or CV accuracy. Threshold-only edits re-read the completed run result. If D1 references `results.json`, the API reads that run's R2 artifact (up to 16 MiB); missing, malformed or oversized results leave quality explicitly unknown rather than guessing.

Sources accept only Kaggle or Hugging Face `owner/dataset` identifiers. Each segment starts with an alphanumeric character and is at most 96 characters. Optional revision: alphanumeric first, up to 128 letters/numbers/dots/underscores/hyphens (`main`, `v1.0`). Optional subset/image/label column: 1–100 letters/numbers/dots/underscores/hyphens (`default`, `image`, `label`). Backend checks match the importer, before paid work is queued.
