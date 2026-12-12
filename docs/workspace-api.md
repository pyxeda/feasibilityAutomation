# Dataset workspace API (0.3)

The UI, external callers, and daily rules use the same services. Every HTTP endpoint requires a verified Cloudflare Access JWT. Shared uploads and artifacts are available to authenticated app staff. Source ZIPs are normalized image snapshots; nothing executes dataset-supplied code.

## Endpoints

| Method / path | Purpose |
|---|---|
| GET/POST `/api/sources` | List / create shared provider searches, repositories, or public ZIP sources |
| PUT `/api/sources/:id` | Replace source settings; disabled sources are excluded from new requests |
| GET/POST `/api/interests` | List / create named search terms, sources and defaults |
| PUT `/api/interests/:id` | Replace interest settings |
| POST `/api/fetch-batches` | Start bounded discovery/download with automatic analysis |
| GET `/api/fetch-batches[/:id]` | Recent batches / individual attempts and outcomes |
| GET `/api/datasets` | Paginated stored datasets; filters described below |
| GET `/api/datasets/:id?page=1` | Dataset, current-run `projectIdeas`, immutable snapshots, and 25 historical runs per page |
| GET `/api/failed-imports?page=1` | File/byte failures, original run input, retry eligibility; 25 per page and full total |
| POST `/api/failed-imports/:runId/retry` | Controls body with `fetchLimits`; idempotent dedicated fetch → analysis; stale/archived conflicts return 409 |
| GET `/api/datasets/:id/download` | Stream the current stored dataset ZIP |
| GET `/api/datasets/:id/local-runner` | Download Python engine, selected settings, snapshot metadata and instructions |
| POST `/api/datasets/:id/analyze` | Queue analysis; optional fetch/analysis controls in body |
| POST `/api/datasets/:id/fetch` | Explicit new snapshot followed by analysis |
| POST `/api/datasets/:id/assignment` | `{studentName: "Student name"}` or `{studentName: null}` |
| POST `/api/datasets/:id/archive` or `/restore` | Hide / restore; existing work finishes |
| POST `/api/dataset-actions` | `{ids: [...], action: "analyze|assign|archive|restore", studentName?: string|null}`; per-row outcomes |
| GET `/api/activity?before=123&dataset=id&status=failed` | 50 indexed events, newest first; use last ID for older events |
| GET `/api/activity/summary?period=day` | Completed/failed operations by day or month; optional `from`, `to`, `subject`; UTC finish dates, includes archived history |
| GET `/api/overview?archived=all` | Full-database operational groups; archived excluded by default |
| GET/POST `/api/automation/rules` | List / create rules; paused by default |
| PUT `/api/automation/rules/:id` | Replace settings and enable/pause |
| POST `/api/automation/preview` | Rule body → counts, planned actions and next local execution |
| POST `/api/automation/rules/:id/run` | Run today's rule once, including if paused; same daily allowance |
| GET `/api/automation/executions[/:id]` | Recent persisted daily decisions / operation status |
| POST `/api/workspace/initialize` | Idempotent legacy registry/upload/snapshot reconciliation |

Dataset list query: `search`, exact `subject`, `filter=needs|running|good|poor|failed|unassigned`, `archived=no|yes|all`, `page=1`, `pageSize=25` (maximum 100), `sort=created_at|fetched_at|name|updated_at|subject_area`, `direction=asc|desc`. Returns `datasets,total,page,pageSize`. Selection actions accept up to 30 explicit IDs. Existing `/api/projects` and `/api/feasibility` routes remain available. The deprecated start endpoint is idempotent; new uploads automatically request analysis.

Mutating fetch, dataset and bulk actions accept `Idempotency-Key`. Reusing it with the same actor/path/body returns the original response; changing the body returns 409. Async responses contain an operation identifier and status URL. Queue wake delivery failures do not roll back accepted work: the scheduled reconciler retries dispatch from D1.

## Examples

Create an interest (use returned `id` below):

```json
{"name":"Plant health","terms":["plant disease","leaf images"],"sourceIds":["kaggle","huggingface"],"defaults":{}}
```

Request up to two successful downloads, at most six attempted downloads:

```json
{"interestIds":["INTEREST_ID"],"maxDatasets":2,"maxAttempts":6,"overrides":{"fetchLimits":{"maxDownloadBytes":104857600,"maxImages":100,"maxSeconds":900},"analysisConfig":{"learningRates":[0.001],"epochs":1,"seed":42,"maxRunSeconds":1800}}}
```

Sources use `{name,kind,enabled}` plus `provider` and optional `query` for search, or `source` for repositories/ZIPs:

```json
{"name":"Public labelled images","kind":"zip","enabled":true,"source":{"provider":"zip","repository":"https://example.org/images.zip"}}
```

Successful downloads count separately from analysis outcomes. Batch work uses snapshotted source/interest settings. Search is bounded to 30 metadata requests per batch, with durable candidate buffers/cursors. Provider cursors are reused across requests; once exhausted, changing the search terms or source configuration starts a fresh discovery stream. Archived and previously reserved sources are not automatically imported again. Explicit re-fetch and manual retry remain available on the dataset detail page, including failed datasets reached from Activity.

## Daily rules

```json
{"name":"Plant health daily","interestId":"INTEREST_ID","sourceIds":["kaggle","huggingface"],"enabled":false,"time":"08:00","timezone":"America/Los_Angeles","target":10,"maxDatasets":5,"maxAttempts":15,"maxAnalyses":10}
```

Every minute a small scheduled handler reconciles pending work and evaluates due rules. Each rule executes at most once per local calendar date. Missed days are not replayed; a missing spring-forward clock minute executes at the next eligible tick, and fall-back repeats do not duplicate the date. Disabled rules do not run automatically. Run now consumes the same daily execution.

Count outstanding non-archived, non-failed first analyses plus download reservations. Reserve automatic-analysis slots for new downloads before selecting existing unprocessed datasets oldest first. A failed analysis requires manual retry. Queue wake-up handling is serialized; dispatch fills up to six analysis CPU container slots plus two download slots. Per-operation ceilings are 20 GiB network bytes / 1 GiB extracted or normalized snapshot / 10,000 images / four hours; these are runtime bounds, not an account billing cap.

## Machine authentication setup

Browser sign-in continues to use the existing Access audience. For unattended callers, configure an Access application scoped specifically to `feasibility.schovia.work/api/*`, retain the existing staff authorization for that path, and add a Service Auth policy for the intended client. Set `CF_ACCESS_API_AUD` to its audience and `CF_ACCESS_SERVICE_IDS` to a comma-separated list of its exact signed `common_name` client IDs. The Worker verifies issuer, signature, expiry and audience before accepting an allowlisted machine identity. Machine actors use `service:<id>` in history and are never registered as app users.

Clients send `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers; never put credentials in URLs, browser code, local runner bundles or repository files. No service credentials are generated by app migrations. Built-in daily rules run internally and do not require an external client credential.

Enable **Enforce cookie path attribute** on the API Access application so its cookie coexists with the staff application's root cookie. Retain Google staff sign-in and enable instant authentication with that identity provider. The client establishes the API session through a top-level `/api/auth/complete` navigation when needed, then returns to the selected view; a return marker prevents redirect loops. This endpoint requires a human identity, rejects machine identities, and accepts only a fragment within this app. The API application need not appear in the Access App Launcher.

The approved production credential, **Feasibility Automation API**, has a one-year lifetime. Its secret is managed in Cloudflare and is not stored in this repository. Verify it without following redirects:

```sh
curl --fail-with-body --silent --show-error \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  https://feasibility.schovia.work/api/overview
```

An authenticated machine receives JSON from the API, receives `403` from `/api/me`, and cannot use the app's UI routes. Requests without authentication remain protected by Access.

## Rollout and recovery

Apply migration 0012 before deploying the Worker. It reconstructs the provider constraint and dependent tables while preserving rows and IDs; a populated SQLite foreign-key migration test covers the operation. Record a D1 Time Travel bookmark before migration. Rollback to the previous Worker remains schema-compatible, but pause rules before rollback. Existing image snapshots and run artifacts remain at their original R2 keys.

Publish the trainer image containing `public_zip.py`, then pin its immutable digest in Wrangler. Do not activate ZIP sources on a Worker using the old image. New rules are paused. Verify a bounded live download-to-analysis chain and download artifacts before enabling daily rules.

Fetch defaults are 20 GiB cumulative network bytes, 10,000 images and 30 minutes. Saved per-dataset overrides and already accepted jobs retain their recorded controls. A single archive must fit available container disk alongside its extraction; the 20 GiB network budget is not a storage guarantee.

## Dedicated URL imports

`POST /api/dataset-imports` accepts `{url, name?, subjectArea?, controls?}` and an optional `Idempotency-Key`; returns `202` with `runId`, `datasetId`, `statusUrl`, and `executionMode: dedicated`. Public HTTPS ZIP URLs and Kaggle/Hugging Face repository URLs are supported. Network/redirect/archive validation is unchanged. Existing source identity is reused, archives require restore, and active datasets return a conflict.

Each URL import uses its own Durable Object/container, outside the six shared analysis slots. Automatic analysis inherits dedicated execution. Idle containers are destroyed, and the usual per-job limits apply. Dedicated imports consume additional compute and remain subject to Cloudflare capacity. Retries through the ordinary dataset action use the shared pool.

## Usable inventory rules and student assignment

Rules support `inventory: usable|outstanding` (default outstanding), `target`, and optional `startsOn` (local YYYY-MM-DD). Usable rules count completed Good, unassigned, non-archived stored datasets; below target they request up to maxDatasets new downloads with reserved automatic analyses, independent of backlog, and do not enqueue existing datasets. At/above target they skip. First scheduled execution waits until startsOn; explicit Run now retains the once-per-local-date allowance.

Dataset/project assignment accepts `{studentName: "Student name"}` or `{studentName: null}`. Names are trimmed, case-preserving and limited to 150 characters. Bulk assign accepts the same field. Legacy email payloads remain accepted for compatibility, without account membership checks. Supplying both name and email is rejected.

Recovery fetch controls additionally accept `maxFiles` (20–500000), `maxExtractedBytes` and `maxSnapshotBytes` (1024–4294967296 each). Recovery transfer/image ceilings are 107374182400 bytes and 100000 selected images; defaults remain 20 GiB, 10000 images, 1800 seconds, 100000 source files and 1 GiB extraction/snapshot. Limits describe budgets, not guaranteed disk capacity. The retry preserves the failed attempt and its source; overrides apply to the new run chain and immutable snapshot, not saved defaults. `projectIdeas` contains its originating `run_id`, `generator_version`, `created_at` and exactly three study plans; it is absent until the current Good run is processed.

### Pipeline status

`GET /api/pipeline` returns active inventory (`good`, `usable`, `poor`), full queued/running counts by kind/execution mode, pool capacity, up to 25 active jobs (running first), latest logged events/validation-fold counts, and the top ten failure reasons in the last 24 hours. Inventory excludes archives; active archived chains and their counts remain visible. Standard staff/service Access authorization applies. Events are not heartbeats or completion-time predictions.

### Expert workflows

- `GET /api/interests/inventory`: ready Good/unassigned/active and pending counts per configured area.
- `GET /api/datasets?filter=ready`: unassigned, completed Good datasets; existing filter/API defaults unchanged.
- `GET /api/failures?page=1&history=false`: current failures across fetch/analysis. `history=true` includes resolved and archived attempts. Existing failed-import endpoints remain compatible.
- `GET /api/datasets/:id/discussion?before=<turn-id>`: latest 20 shared exchanges, chronological, with `hasMore`.
- `POST /api/datasets/:id/discussion`: `{message, requestKey}` (1–3000 characters, UUID). Returns the saved turn. Request-key reuse returns the same exchange; changed content conflicts. Concurrent turns conflict. Model failure returns 503 with a request ID and saves no partial turn. Standard staff/service Access applies; actor is server-derived.

`POST /failures/:runId/retry-analysis` accepts analysis controls and an idempotency key. Returns 202; stale attempts and archived projects return 409.

Dashboard: `GET /api/dashboard` returns category rows and totals. `GET /api/dashboard/datasets?subject=…&state=…&page=1&pageSize=25` returns matching records and total; omit either filter for row/column totals, both for grand total. States: `unassigned_good`, `in_progress`, `unprocessed`, `failed`, `poor`, `assigned_good`, `archived`. Page size 1–100. Both endpoints require existing staff/machine authentication. New analysis configs require `expandSample:false` (default); queued analyses receive this at admission.

`GET /api/pipeline` includes `jobs[].eta`: `state`, `basis`, and when measurable `remainingSeconds`, `finishAt`, optional `upperSeconds` (legacy expansion), and `budgetRisk`. States: estimated, estimating, waiting, finishing, overdue, unavailable. Client polling recalculates from persisted events; no queue wait or subsequent automatic job is included.

New analysis admission adds `timeExtensionPolicy:"promising-v1"`. The base `maxRunSeconds` remains 60–14400; eligible runs receive that many additional seconds once (total ceiling 28800). Pipeline jobs expose `timeExtension` from the persisted event, and ETA budget warnings use the earned deadline. Download limits are unchanged.

`POST /api/datasets/:id/mark-good` and `/undo-quality-override` accept `{ "runId": "current completed analysis ID", "reason": "optional" }` and idempotency keys. They return 200 with effective feasibility and unchanged accuracy; stale, archived, missing-score or ineligible reviews return 409. Audit actor comes from authentication. Dashboard dataset results include accuracy and per-row progress (ETA and lastCompletedEvent).


### Completed Feasibilities: outcomes

Staff can save Successful, Unsuccessful, or Not assessed while adding a report or through Edit outcome. Existing reports start as Not assessed; this field reflects a staff assessment, not an automated training result. Unsuccessful reports remain visible in All outcomes and the Unsuccessful filter, but Ready to assign excludes them and the assignment API refuses new claims. Existing assignments stay intact and may be released. Changing an outcome neither sends notifications nor changes file permissions.

The library list supports an optional outcome filter (successful, unsuccessful, not_assessed). Staff use PATCH /api/completed-feasibilities/:id/outcome with outcome and revision to edit a saved record. Outcome edits and assignment changes share a revision; after a conflict, refresh and retry with the current record. Migration 0024 is additive and leaves all previous report and assignment data intact.

Successful studies support GET and PATCH /api/completed-feasibilities/:id/plan. GET returns plan (null for an existing unplanned record) and revision. PATCH takes {revision, plan}; planning shares the project's optimistic revision with outcome and assignment edits. Migration 0025 adds an optional JSON plan without changing historical outcomes or assignments. Switching away from Successful hides the retained plan until the outcome is Successful again. Staff record an estimated finish, review date/rationale and up to eight conference tracks with links and optionally verified deadlines. No conference is crawled or submitted to. Date comparisons are advisory; equal dates require checking the organizer's cutoff time.
