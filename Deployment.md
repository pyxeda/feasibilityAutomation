# Feasibility Automation — deployment

App: https://feasibility.schovia.work · Repository: https://github.com/pyxeda/feasibilityAutomation. Deploy from reconciled `main`; `wrangler.jsonc` is the resource/binding source of truth. Standard Schovia Access/Cloudflare setup applies.


Deploy the additive publication-catalog decision migration before the Worker. Reconcile explicit reviewed project IDs in one guarded write, retaining an inventory snapshot and leaving pipeline controls untouched.

## Release

```sh
npm ci
npm run validate:release
npx wrangler deploy --dry-run
npx wrangler d1 migrations list feasibility-db --remote
# Before a migration, record a D1 Time Travel bookmark and check active work.
npx wrangler d1 migrations apply feasibility-db --remote
npx wrangler deploy
```

Python environment: Python 3.11, `python3.11 -m venv training/.venv`, then install `training/requirements.txt`. The Worker deployment uses the existing immutable trainer digest. For trainer changes, test/build/publish the container first, pin its digest in Wrangler, deploy, and repeat a bounded fetch → analysis smoke. Do not replace an active trainer during rollout.

Verify staff sign-in, API denial without credentials, all workspace pages, dataset/artifact downloads and rule preview. Keep new daily rules disabled until their preview and end-to-end checks pass. Preserve previous Worker version and schema compatibility for rollback. Detailed evidence: [release verification](docs/release-verification.md).

Cloudflare Workers Builds/GitHub automatic deployment is **not connected**; releases currently use Wrangler. No GitHub Actions deployment and no external alert destination are configured.

## Where to enter the API keys

No keys are needed in the web app or its built-in Automation page. Store the copied pair in your external caller's secret manager/environment:

| Stored value | Environment name | HTTP header |
|---|---|---|
| Client ID | `CF_ACCESS_CLIENT_ID` | `CF-Access-Client-Id` |
| Client Secret | `CF_ACCESS_CLIENT_SECRET` | `CF-Access-Client-Secret` |

In Postman, enter the pair under **Headers** on a request to `https://feasibility.schovia.work/api/overview`. In a script/CI runner, inject the two environment variables and send those headers on every request. Do not enter them as Kaggle/Hugging Face credentials, Worker source variables, URL parameters or frontend settings. The app already recognizes this one-year service credential; no additional app-side secret is required. See [API examples](docs/workspace-api.md).

## Recovery

Pause affected daily rules, inspect Activity/run logs, and retry failed work explicitly. Busy queued work requires no retry. Roll back the Worker with `npx wrangler rollback <version-id>` only after checking schema compatibility; never reverse populated migrations blindly. R2 snapshots/history remain intact. Rotate the API credential before expiry; update its exact allowlisted client ID and verify API-only scope.

Pool/reporting release: apply additive migrations 0014/0015 before deploying the Worker. Keep the original singleton DO name as the first pool slot to preserve active work. No trainer image change is needed. The pool has six analysis and two download CPU slots; dedicated URL imports allocate additional per-run trainers. Verify distinct run claims, daily/monthly summaries and one bounded dedicated import after rollout.

Work on `main` and push after `npm run validate:release` passes, as authorized by Amit. The release gate includes all JavaScript/catalog checks, populated migrations, build and Python tests. It uses `training/.venv` when present; set `FEASIBILITY_PYTHON` for another environment. Active-job preservation and bounded live checks remain required for runtime changes.

Project ideas: apply additive migration 0016 before deploying the Worker. Minute reconciliation backfills up to 25 current Good analyses per tick without retraining or interrupting active jobs. Verify Details and `dataset_project_ideas` coverage before declaring backfill complete.

Failed-import recovery requires the separately tested `images.recovery` digest before exposing retries. Keep `images.base` unchanged during rollout. Verify one dedicated retry and automatic analysis, local-runner limits and stale-attempt conflicts; archive smoke datasets afterwards. If direct deploy returns Cloudflare 10013, version upload can stage a release, but production promotion must also succeed before declaring it live.

Throughput rollout: no migration or image replacement. Keep all existing trainer names/digests; new download slots are allocated only when needed. Verify existing running IDs survive and queued fetches start independently, then confirm durable snapshot → analysis handoff. Maximum pooled compute is eight concurrent containers: six analyses and two downloads.

Expert UI/discussion release: apply additive migration 0017 before deploying the AI binding. No trainer image change. Verify staff-authenticated AI question → persisted answer → reload, invalid/unauthenticated requests, comparison/assignment, and both downloads. Workers AI inference uses the account allowance/billing; dataset/trainer jobs remain separate.

Cost-control rollout: no database migration. Publish/test the `economy` image and add it alongside unchanged base/recovery digests. New configurations use adaptive sampling; existing configurations and snapshots are not rewritten. Verify a small live fetch selects `standard-2`, persists its snapshot, and automatically starts analysis on `standard-4`; check pre-existing run IDs/claims survive. Benchmark identical downloads at 1 CPU/6 GiB and 4 CPU/12 GiB before choosing the smaller instance. Archive release fixtures.

STS categories: apply additive migration 0018, deploy the validated build, then verify both interests through Sources and Find datasets before replenishing inventory. Trainer images and active jobs are unchanged.

Six-slot/screening rollout: append pool-4/5/6; retain singleton/pool-2/3 and both download slots. Add the tested screening image alongside base/recovery/economy digests; never replace active images. No migration. Verify old run claims survive, six analyses are admitted, and a bounded new-protocol fetch → snapshot → analysis exports artifacts and a matching local runner.

Single-pass/dashboard rollout: no migration. Publish and pin a new `singlepass` image alias, retaining all existing aliases. Admission applies the no-expansion policy to queued analyses; active jobs are untouched. Validate matrix totals/drill-downs and a bounded live analysis before completion.

ETA/visibility update needs only a Worker/UI deployment; no schema or trainer-image changes. Verify running-job ETA refresh and nonzero dashboard drill-downs while active jobs continue.

Promising continuation: add the tested `continuation` image alias; retain every earlier digest. Deploy the compatible Worker after image publication. Only newly admitted analyses use this image/policy. Check active claims survive, a bounded analysis emits at most one extension and completes final evaluation, and the local kit includes `time_budget.py`. No migration.

Dashboard review release: apply additive migration 0019 before the Worker. Retain all trainer digests and active claims. Verify Mark Good → Undo restores the original score/status; check Failed recovery and live modal ETA. No new training is required for this reporting/review release.

Research release: apply migration 0020 before the Worker. Existing minute Cron backfills current Good runs automatically, at most six per tick with two concurrent claims globally; validate completed/failed coverage in `dataset_research`. Public scholarly lookups (Crossref, with OpenAlex/Europe PMC fallback) need no new credential; existing Workers AI binding handles synthesis. Verify a real report, saved discussion context, source links and metric drill-through. Trainer image digests and active jobs remain unchanged.

Source/options rollout: apply migration 0021, then deploy Worker/UI; trainer images remain unchanged. Verify Zenodo/UCI source choices, a bounded source fetch → automatic analysis, snapshot size, App/Hardware tabs and current-Good extension coverage. PUBLIC_SOURCE_SMOKE=1 npm test -- tests/public-source-live.test.ts checks live public metadata only. New sources are available for selection; existing source preferences and daily rules are preserved.

### Completed Feasibilities release
Migration `0023_completed_feasibilities.sql` adds two isolated tables and indexes. Apply it before promoting the new application version. Older code does not use those tables; a Worker rollback does not discard library records. The release does not change trainer images, job scheduling, Access, Drive permissions or credentials. Verify anonymous/service access is blocked and smoke-test the add/filter/assign/notification flow with synthetic data locally.

### Object detection

The Object detection UI and downloadable source kit are static app assets. No new Worker binding, database migration, container image, weight cache or service key is needed. Running the selectable Ultralytics models requires an independently provisioned and approved local runtime plus a model registry with exact version and checkpoint SHA-256. A hosted integration requires a separate entitlement and container/cost validation; the existing live classification worker does not run this detection kit.


Completed Studies email uses the STUDY_EMAIL Cloudflare Email Sending binding and feasibility@schovia.work. Apply migration 0026 before deploying. Email is opt-in per new study; the existing scheduled tick drains the D1 outbox. The application permits only Pyxeda, Schovia, and AIClub recipient domains. Email contains a fixed authenticated library link and does not expand app or file access. Group owners must allow the sender.

### Project registry release
Apply additive migration 0027 before the 0.4.10 Worker. The migration keeps existing IDs, assigns native IDs only to completed analyses with numeric holdout performance meeting their recorded cutoff, and never sends mail or publishes a study. It also adds the report uploads, comment history and optional approved email snapshot. Check no active training/dispatch before rolling; no container image changes are needed. On rollback, leave this additive migration in place so allocated IDs remain reserved. Use a fictional study and isolated D1 for smoke testing; do not use a production mailing group for tests.

### Editable feasibility reports and Google Workspace

Completed image-classification runs with measured holdout evidence offer an editable
DOCX next to the PDF. Download it from the authenticated run's deliverables and
open it with Google Docs if an editable document is needed. Upload the generated
copy to an existing approved Pyxeda folder, not a public folder. Before sharing,
review publication evidence, source licensing, and any staff-only run links.
The evaluated dataset link in the document still requires Feasibility access.
An evidence-backed TIE uses the explicitly linked study's saved basis; otherwise
it is marked unassessed. Existing reports and datasets are never reshared.

This is a manual bridge, not automatic Google Docs publishing. Before enabling
native publishing, provision a dedicated Workspace writer with access only to
an approved internal reports location. Verify effective folder audience and
writer ability with a synthetic document; use inherited Pyxeda-only reader access
and never add a public grant. Confirm domain access and external denial as a
separate deployment gate. Use a stable run-to-document identifier to make retries
idempotent and keep publishing failures separate from training completion.

### Publication review while processing is paused

Do not restore the minute schedule or resume queue delivery as part of a source-paper or publication-policy release. Production is deliberately configured with an empty cron list until bulk processing is explicitly resumed. Verify both the schedule and the queue after rollout. A scoped one-project review must never dispatch the general queue, change the existing technical run, or publish a permissive decision from an unverified result. A verified original publication does not clear third-party input rights.

Apply additive migration 0042 before deploying mentor ideas. Existing dataset-only imports and production scheduler settings are unchanged.

## Mentor-only dispatch during a bulk pause

The `*/5 * * * *` trigger processes only explicitly submitted mentor ideas. It handles download, analysis handoff, and mentor review. Its dedicated trainer allows one run at a time. Keep the shared queue delivery paused and do not add the old general scheduler. Verify a real mentor run starts and that no unrelated queued work moves. To roll back, remove this trigger before rolling back the Worker: older code handles every trigger as general reconciliation.

Mentor review rounds (0.4.58): apply only additive migration 0043 before promoting the Worker. Keep the existing five-minute mentor-only tick and bulk delivery pause. Rollback is Worker-only: leave the additive migration and any review history intact.

Public image import runs in the pinned `Trainer.images.importer` container. Rebuild it from the existing amd64 screening image with the verified ingest overlay when changing public fetch normalization. Existing analysis image variants remain unchanged. The scoped mentor poll continues independently of the bulk delivery pause.

Before publishing a mentor experiment image, run the no-network compact comparison fixture through the built container's real runner; importing the HTTP server alone does not exercise lazy dependencies.

## Mentor autonomous evaluation
\nPin the separate mentor experiment container digest; verify its pretrained checkpoints offline and keep the production bulk queue pause unchanged. Mentors remain served by their existing isolated five-minute dispatch. No migration is needed for this release.
