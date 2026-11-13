# Feasibility Automation — engineering

One Cloudflare Worker hosts React/Vite assets, Hono API, Queue consumer and Cron handler. D1 stores configuration/workflow state; private R2 stores snapshots/artifacts. A singleton Durable Object controls one Python/PyTorch Container. See [API contracts](docs/workspace-api.md) and [trainer details](training/README.md).

## Data and execution

- `dataset_projects` is the shared record; `feasibility_runs` and `dataset_snapshots` preserve execution and immutable R2 identities. Source registry keys use provider/repository/revision/subset or normalized ZIP URL. Assignment and archive metadata are independent of feasibility.
- Workspace settings hold sources, interests and rules. Fetch batches persist candidates, source cursors, attempts and stop reasons. D1 batches and unique reservations protect concurrent imports; explicit re-fetch produces a new snapshot.
- UI/API/Cron call the same workspace service. Accepted jobs persist in D1 before Queue wake-up. Queue messages trigger reconciliation; they are not the waiting room. A busy trainer leaves work pending without consuming dispatch retries.
- A validated fetch stores ZIP/provenance before completion. Reconciliation creates a deterministic analysis child exactly once. Completion and the minute Cron tick wake pending work; interrupted handoffs are recoverable.
- Daily decisions are persisted once per rule/local date. Timezone conversion handles DST; missed dates are not replayed. Outstanding work includes reserved downloads and pending/running first analyses, excluding archives and failed analyses. Shared reservations account for automatic-analysis capacity.
- Project audit events feed workspace activity; operational aggregation and dataset pagination run in D1. Migration 0012 retains legacy IDs/runs/audit, reconstructs shared records, and verifies R2 objects before sharing uploads; 0013 seeds research interests.

## Boundaries

- Access assertions are verified for signature, issuer, audience and expiry. Human sign-in uses the existing staff policy; allowlisted service identities are restricted to `/api/*`, audited as `service:<id>`, and excluded from assignee lists. The API Access app has a path-scoped cookie and browser sign-in handoff.
- Provider importers enforce HTTPS host/redirect restrictions. Direct ZIP imports validate public addresses at connection/redirect time and pin DNS resolution. Archive/image validation rejects unsafe paths, invalid labels and excessive sizes; dataset code is never executed.
- Analysis containers have no Internet; fetch containers only use the importer. The image includes pretrained weights. Durable Object alarms and subprocess timeouts bound execution; a stopped container becomes an explicit failure.
- Analysis removes exact decoded-image duplicates, rejects conflicting labels, ignores existing splits, balances classes, reserves a 10% holdout, selects learning rate with five-fold CV, then refits and evaluates holdout once. No subject-level/near-duplicate leakage detection.
- Async APIs return operation/status URLs and accept idempotency keys for fetch/dataset actions. Legacy APIs remain. Local runner bundles pinned dependencies, configuration and snapshot metadata, never service credentials.
