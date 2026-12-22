# Feasibility Automation

Schovia internal app: a shared image-dataset workspace with bounded discovery/downloads, automatic feasibility, assignment, activity and daily automation.

Production: https://feasibility.schovia.work (Cloudflare Access / Google). Public source: https://github.com/pyxeda/feasibilityAutomation.

## License

Feasibility Automation project code is licensed under [GNU Affero General Public License v3.0 only](LICENSE) (SPDX: `AGPL-3.0-only`). Third-party software, model weights, and datasets remain subject to their own terms. This does not license private workspace data, credentials, or user uploads.

## Documentation

- [ProductMRD.md](ProductMRD.md) — product workflow, limits and scope.
- [EnggDesign.md](EnggDesign.md) — runtime, persistence and security boundaries.
- [Deployment.md](Deployment.md) — release, API keys and recovery.
- [Troubleshooting.md](Troubleshooting.md) — operational diagnosis.

## Architecture

React/Vite SPA + Hono API + queue consumer in one Worker. Cloudflare Access JWTs are verified on every application request; the minimal /health endpoint is liveness only. Existing Schovia wildcard Access audience is reused, not broadened. D1 stores catalog, run metadata and log indexes. R2 privately stores uploaded datasets, chronological event objects, full logs, split manifests, metric results, and model artifacts. Uploaded datasets and their runs are shared among authenticated app staff once stored. Project-linked runs, artifacts and assignments are shared among authenticated app staff; the user requested collaborative project management. Dataset catalog/discovery is also shared. Assignment does not change Access permissions or send external notifications.

A pool of three named Durable Objects orchestrates up to three Cloudflare CPU Containers (standard-4: 4 vCPU, 12 GiB). No public container endpoint or third-party compute. Training has no runtime Internet access; fetch-only jobs enable networking for the fixed public-source importer, which enforces official HTTPS host/redirect allowlists and never executes dataset code. The container receives dataset bytes internally, with pretrained weights baked in the image. Up to four hours per run is enforced by both the container subprocess watchdog and Durable Object alarm. Idle/stopped jobs are destroyed. Further jobs wait in the durable queue. Max compute at full active CPU is about $0.401/hour or $1.61 for four hours before allowances, excluding Workers/DO, R2/D1/Queues and network fees. This is a bounded runtime, not a global account billing cap. There is no GPU; larger datasets may time out.

Two deliberate deviations: the existing isolated Drizzle catalog repository is preserved to retain tested source behavior (new run repositories use plain SQL); Python/PyTorch runs in Containers because Workers cannot train ResNet152. See source provenance and training/README.md.

## Workflows

**Dataset discovery** retains metadata discovery/refresh, durable frontier/cursors/leases/retries, domains, date evidence, count ranges, grouping/exclusions, usage states, bounded research-use evidence, CSV/JSON export and logs. It does not download datasets or bypass source permissions. New catalog starts empty; existing source database is not copied.

**Image feasibility** accepts a local directory or ZIP. The relative directory path is preserved; a web server cannot access arbitrary paths on your computer. CLI supports a true local path. V1 upload limit 100 MiB; extracted archive limit 1 GiB. At least two class directories, ten unique readable images each. Existing train/test/folds are detected, warned and ignored. All images are merged; exact decoded-image duplicates removed, all observed copies with conflicting labels quarantined and reported. Each class is downsampled to smallest class, then stratified 90/10 train/holdout. Five-fold CV evaluates each learning rate with independent pretrained ResNet152 models. Highest mean CV accuracy selects the rate, a fresh model is fit on the 90%, then holdout is evaluated exactly once. Logs include all fold and final metrics, counts, warnings and selection evidence. See training/README.md for limitations.

## Development

Node 24 LTS recommended; Python3.11. Docker/Colima required for container builds.

```
npm ci
npm run validate
python3 -m venv training/.venv
training/.venv/bin/pip install -r training/requirements.txt
training/.venv/bin/python -m unittest discover -s training/tests -v
npm run cf:migrate:local
npm run dev:worker
npm run dev
```

Development bypass only works with ENVIRONMENT=local, ALLOW_DEV_AUTH=true and loopback host. Production rejects it. Local app at http://127.0.0.1:5186.

## Deployment

```
npm run validate:release
npm run cf:migrate:remote
npm run cf:deploy
```

Never commit credentials, change existing Access policy, or enable workers.dev/preview bypass. Deployment is authorized for this project; new credentials or broader GitHub app access still require approval. Cloudflare Workers Builds should connect private pyxeda/feasibilityAutomation main, root /, build `npm run validate`, deploy `npm run cf:deploy`, Node24. No GitHub Actions. Configuration is not proof that the integration is connected; inspect live build status. The production trainer is pinned to an immutable image digest. Worker-only Builds do not need Docker. Training changes require a separately tested image release before updating that digest.

Trainer release (Docker available): `npx wrangler containers build training -t feasibility-automation-trainer-base:<release> --push`, then pin the returned registry image digest in `containers[0].images.base.image`, commit it, and deploy. Re-run Python tests and a complete production smoke experiment for every trainer change. Initial release used an authenticated host-side Skopeo upload because Docker registry uploads repeatedly lost their network connection; no runtime credentials are baked into the image.

## Operations and verification

Structured request logs include request ID, method, status and latency, not uploaded data or tokens. R2 events persist incrementally, independent of transient process logs. Poll failures retry and end at runtime cap; unexpected container exit marks failure, never success. Failed runs retain whatever events were persisted. If export fails, the job is not marked completed. The event viewer follows sequence cursors through 500-entry pages and continues polling, showing newest progress first without truncating history at the first page. Switching runs cancels the prior request and clears its displayed history. The downloadable full log artifact retains all events.

Authenticated POST /api/ops/tests runs safe Access/D1/R2 probes, retains history, emits production_test_failed on errors. GET /api/ops/tests returns history. It does not run costly training or external crawls. Comprehensive live training and browser QA are separate release checks. External alert destinations must be configured explicitly; logs alone do not establish notifications.

Target availability 99.9% for control-plane operations; training is best effort within budget. Use Cloudflare Workers Observability and request IDs; D1 Time Travel per account policy; R2 retention currently indefinite until an authorized deletion policy is established. Do not upload unnecessary private data. No automatic deletion or external notifications are enabled.

Rollback: `wrangler rollback <previous-version-id>` after verifying schema compatibility. Schema migrations are additive. Queue failures: inspect feasibility_runs errors and logs; run a new experiment after fixing cause, never silently retry paid training. Queued jobs remain in D1 while all three trainer slots are busy; Queue messages and the minute Cron tick wake dispatch. Recovery requires original R2 dataset and run config; completed runs are immutable from the UI.

Interrupted uploads can remain in receiving state. Create a fresh run; do not unlock an upload while its write may still be active.

Large metric summaries (>500,000 JSON characters) remain in the full R2 results/log artifacts; D1 holds an artifact reference rather than exceeding its row limit. Waiting behind another job does not consume a retry budget; repeated actual dispatch failures are surfaced for manual retry.

## Legacy project API (0.2 compatibility)

The legacy project API and metadata catalog remain available. The current UI uses **Datasets** and **Get datasets**; successful downloads automatically queue analysis. The normalized fetched snapshot feeds ResNet152 directly; manual download/upload is not required. Both operations use the same three-slot pool, and each has a visible capped runtime budget. Daily processing is configured through Automation.

Public fetch supports Kaggle image archives and Hugging Face embedded-image/ClassLabel Parquet, raw image folders, or a single ZIP. No credentials, gated/private access, arbitrary image URLs or remote dataset scripts. See training/README.md for formats and restrictions. Provider license metadata is informational, not a rights guarantee.

Defaults are 20 GiB download budget, 10,000 images, 30-minute fetch budget and 80% holdout-accuracy Good threshold. Users can override these in project controls, up to explicit safety ceilings: 20 GiB network budget, 1 GiB extracted/normalized dataset, 10,000 images, 1,000 categories, four-hour job duration, five learning rates and 30 epochs. The original browser upload limit remains 100 MiB. The three-job and per-job CPU/time limits cannot be overridden in the app. Image-cap sampling is deterministic per category and is logged, never silent first-N truncation. Actual analysis still downsamples to the smallest category.

Lifecycle: discovered → fetch queued/fetching → fetched → analysis queued/analyzing → completed, or failed with explicit reason. Failed analysis can reuse its immutable fetched snapshot. Source changes invalidate the snapshot; configuration changes invalidate prior evaluation. Good/Poor is a transparent configurable holdout-accuracy threshold, NOT statistical certification. Failed/unprocessed results stay Unknown. Assigned is an independent workflow label retaining the underlying quality. Assignment accepts a free-text student name; student sign-in is not required. Changes and system transitions are audited.

**Operational control** groups all projects by subject, stage, quality, assignment and dataset-fetched date (UTC). Filtered project lists show at most 500 rows with an explicit truncation notice; operational counts cover the full database. Stored standalone uploads are now shared with their original run history after R2 verification.

Zenodo and UCI are supported for public image-classification ZIP discovery. Additional future options: TensorFlow Datasets/Torchvision benchmarks and OpenML; verify each dataset's labels, license and access requirements.

## Shared workspace (0.3)

**Datasets** is the default page. **Get datasets** requests a successful-download target across saved interests/sources, replaces failed candidates within a separate attempt budget, and automatically queues feasibility after durable storage. **Sources & interests** configures provider searches, repositories and public HTTPS ZIP links. **Activity** records operations and includes full-database operational counts. **Automation** previews and schedules daily replenishment and first analyses; new rules are paused.

Dataset actions include cloud analysis, stable snapshot download, a versioned local runner, assignment/unassignment, and archive/restore. Archive hides a dataset from normal views and future automation; requested work finishes. Existing uploads become shared with their original history and stored timestamps. Original APIs and legacy navigation remain compatible.

See [workspace API and rollout guide](docs/workspace-api.md) for programmatic examples, daily budgets, durable dispatch, migration/recovery, and optional machine-credential configuration. A queued job no longer fails merely because all trainer slots are busy. Cloudflare Cron reconciles accepted work and evaluates daily rules. The original four-hour/CPU/byte ceilings still apply.

### Completed Feasibilities

Open **Completed Feasibilities** for studies already completed outside the trainer. Add the report (Google Docs), dataset URL, title, modality, domain, and a stable project ID. Use the supplied ID or enter the team's shared ID to match the external report and dataset. Links are stored, not fetched, and saving does not upload any dataset, grant access, or start a training run.

Filter by project ID/title/summary, modality, domain, and assignment status. An available study can be assigned once; release it explicitly before reassigning. Optional recipients must already have a workspace account, and receive a private in-app alert under **My notifications**. No emails or Slack messages are sent; learners are not contacted.

### Publication verification and workshop ideas

A publication review automatically retries an unavailable exact-source lookup and searches the verified dataset name or original paper title when the initial literature lookup lacks source-linked usage. It records missing evidence rather than asking the reviewer to provide it or treating search failure as novelty. Proposal generation is independent of the readiness verdict: it targets three distinct, untested study designs drawn only from the same dataset, without additional human input. Supported directions include split and annotation audits, alternative predictors, controlled model or augmentation tests, and low-power feasibility questions. Incomplete or restricted cases are labeled; missing provenance, rights, comparable results or venue evidence never becomes an assignment-ready finding. A publication review does not run model training or change the technical result.

### Staff feasibility ratings
Staff-submitted projects are Good by default unless staff records another rating. Previous explicit unsuccessful reports remain Poor. Quick Upload requires a selection of Good, Poor, Failed, or Weak; staff can revise the rating in Completed Feasibilities without changing the historical assessment. The Dashboard shows the staff rating separately from any technical result or automated publication review. The Good total includes both assigned and unassigned studies. The origin breakdown distinguishes staff uploads, verified Automator batches, and Nature reviews with a matching Dot creation and audit record. Staff Good is not evidence of technical validation, a verified workshop comparison, or any other publication requirement.

Quick Upload reads a Google Doc export or the report text extracted from a local PDF, TXT, or Markdown file, then proposes a title, catalog category, and evidence-backed TIE before saving. Private reports do not need to be shared publicly. When the report is unreadable or the evidence is inconclusive, it still saves valid links and the selected rating. The upload receipt flags any provisional title or Needs classification category. Staff may attach readable text before saving for stronger suggestions, or edit the study later. An undocumented TIE remains Needs Review; no expiry is guessed. An explicit staff title, category, and rating take precedence.
