# Feasibility Automation — engineering

One Cloudflare Worker hosts React/Vite assets, Hono API, Queue consumer and Cron handler. D1 stores configuration/workflow state; private R2 stores snapshots/artifacts. Three analysis and two download Durable Objects each control one Python/PyTorch Container; idle slots start only when work is queued. See [API contracts](docs/workspace-api.md) and [trainer details](training/README.md).

## Data and execution

- `dataset_projects` is the shared record; `feasibility_runs` and `dataset_snapshots` preserve execution and immutable R2 identities. Source registry keys use provider/repository/revision/subset or normalized ZIP URL. Assignment and archive metadata are independent of feasibility.
- Workspace settings hold sources, interests and rules. Fetch batches persist candidates, source cursors, attempts and stop reasons. D1 batches and unique reservations protect concurrent imports; explicit re-fetch produces a new snapshot.
- UI/API/Cron call the same workspace service. Accepted jobs persist in D1 before Queue wake-up. Queue messages trigger reconciliation; they are not the waiting room. A busy trainer leaves work pending without consuming dispatch retries.
- A validated fetch stores ZIP/provenance before completion. Reconciliation creates a deterministic analysis child exactly once. Completion and the minute Cron tick wake pending work; interrupted handoffs are recoverable.
- Daily decisions are persisted once per rule/local date. Timezone conversion handles DST; missed dates are not replayed. Outstanding work includes reserved downloads and pending/running first analyses, excluding archives and failed analyses. Shared reservations account for automatic-analysis capacity.
- Project audit events feed workspace activity; operational aggregation and dataset pagination run in D1. Migration 0012 retains legacy IDs/runs/audit, reconstructs shared records, and verifies R2 objects before sharing uploads; 0013 seeds research interests.

## Boundaries

- Access assertions are verified for signature, issuer, audience and expiry. Human sign-in uses the existing staff policy; allowlisted service identities are restricted to `/api/*`, audited as `service:<id>`, and never registered as app users. The API Access app has a path-scoped cookie and browser sign-in handoff.
- Provider importers enforce HTTPS host/redirect restrictions. Direct ZIP imports validate public addresses at connection/redirect time and pin DNS resolution. Archive/image validation rejects unsafe paths, invalid labels and excessive sizes; dataset code is never executed.
- Analysis containers have no Internet; fetch containers only use the importer. The image includes pretrained weights. Durable Object alarms and subprocess timeouts bound execution; a stopped container becomes an explicit failure.
- Analysis removes exact decoded-image duplicates, rejects conflicting labels, ignores existing splits, balances classes, reserves a 10% holdout, selects learning rate with five-fold CV, then refits and evaluates holdout once. No subject-level/near-duplicate leakage detection.
- Async APIs return operation/status URLs and accept idempotency keys for fetch/dataset actions. Legacy APIs remain. Local runner bundles pinned dependencies, configuration and snapshot metadata, never service credentials.

Trainer admission uses an atomic D1 claim per run and stable slot names (including the legacy singleton). Concurrent dispatches cannot start the same run twice. Queued claims abandoned during startup fail explicitly after ten minutes; busy slots do not consume dispatch retries. Completion wakes the pool and idle containers are destroyed. Activity summaries group terminal runs by persisted finish date in UTC; daily/monthly totals include archived history and count retries separately.

URL imports persist `execution_mode=dedicated`; dispatch selects a separate DO per run while pool workers ignore those runs. The automatic analysis child inherits execution mode. Source identity reuse and request idempotency avoid accidental duplicate imports. New dedicated work can start concurrently with all three pool slots; platform capacity still applies.

Project ideas use a deterministic versioned generator from dataset name/subject. Migration 0016 stores one immutable suggestion set per Good analysis run. Completion writes it; bounded reconciliation backfills/repairs omissions, including archived Good records. Run-key uniqueness prevents duplicates; ideas do not change feasibility or consume trainer slots.

Recovery uses existing idempotent operations and dedicated per-run trainer DOs outside the shared pool. Overrides persist in run input, flow to automatic analysis and snapshot provenance/local runner, and never change saved defaults. Recovery permits 100 GiB cumulative transfer, 500,000 source files, 100,000 selected images and 4 GiB extracted/snapshot data; disk/pixel/path/network safeguards remain. A separate recovery image alias preserves active base-image jobs.

Dispatch partitions pending work by job kind: stable `singleton`, `pool-2`, `pool-3` names admit analysis; `download-1`, `download-2` admit fetches. Existing occupancy is honored regardless of kind during rollout. Reconciliation rotates two batches per pass, including waiting/error batches, to prevent discovery starvation. Candidate metadata retains reported bytes; skips are audited and do not reserve a source. `/api/pipeline` aggregates all active operations and inventory, returning at most 25 progress rows with logged fold/event information. No ETA is inferred from sparse events.

Project discussions use Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) behind the existing Access boundary. Migration 0017 stores shared question/answer pairs, actor, model and context run. Per-project leases serialize turns; actor/request-key uniqueness makes retries idempotent. Failed calls save no partial exchange. Context is bounded metadata/results/ideas and recent discussion; assignment names are excluded. No tools, browsing or dataset-file execution.

Cost policy: `dataset-preflight.ts` gates search relevance and provider task/schema/size metadata; Python repeats metadata/manifest checks before transferring dataset files. Unknown metadata is not proof of incompatibility. Explicit URL/repository imports bypass only relevance. Download `standard-2` requires known source ≤2 GiB, extraction/snapshot ≤1 GiB each, ≤2,000 images and ≤100,000 files; otherwise `standard-4`. Existing queued/running configs without `samplingMode` retain their original image/protocol. New runs select the separately pinned `economy` image.

Adaptive analysis deterministically balances up to `maxAnalysisImages` (default 2,000), reserves 10%/class holdout once, and cross-validates up to 1,000 remaining training images. Expand to the remaining balanced sample if the best CV mean + max(0.05, 2×fold SD) reaches the configured quality threshold; this is a conservative heuristic, not a confidence interval. Refit once and evaluate the untouched holdout once. Sampling/decisions, both stage trials, final manifest and resource measurements are retained. Full mode and historic kits preserve the previous protocol. No extra queued analysis is created, so retries and daily analysis reservations remain unchanged.

Category seeds: migration 0018 adds two STS-inspired interests with image-specific search terms and provenance. It preserves existing edits and creates no fetches or schedules.
