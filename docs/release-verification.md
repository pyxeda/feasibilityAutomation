# V1 release verification · 2026-11-12

## Automated checks

- TypeScript typecheck, Vite production build and migration validation against actual SQLite.
- 31 Worker/UI tests: Access JWT, ownership, CSRF, upload concurrency, queue/deadline safety, log pagination and metric summaries.
- 51 inherited crawler/catalog tests; core metadata and research behavior retained.
- 15 Python tests including archive safety, label discovery, balancing, split disjointness, tuning protocol, failure logs and actual ResNet152 forward/backward.
- npm audit: zero known vulnerabilities at verification time.

## Production verification

- https://feasibility.schovia.work denies unauthenticated requests; signed-in Google Access session loads both tab groups. Existing wildcard Access policy and audience verified without modification.
- Safe operations probe passed Access, D1 and R2. Probe ID: `172b1959-2f2c-4cdf-838c-72fd63de1ea0`.
- Catalog: five-page bounded crawl produced 13 source listings grouped into 10 candidates, including three metadata matches. Two unavailable source pages were explicitly reported as failed. This validates persistence and failure reporting, not universal third-party availability.
- Training run `f80ae8b9-7d8d-489b-a44d-28ef47e58c8a` completed on the deployed Cloudflare CPU Container: 20 synthetic RGB images, two classes, 10 images each, original train/test directories, two learning rates and one epoch per fold.
- Confirmed prior-splits warning, 20 balanced images, 18 training / 2 holdout, 10 fold-metric events (five folds times two rates), selection by CV, fresh refit, and exactly one holdout-metric event. Complete log contains 28 events.
- Best learning rate: 0.0001. Synthetic holdout accuracy/precision/recall/F1: 1.0. This deliberately easy smoke fixture is NOT evidence of performance on real datasets.
- Authenticated browser downloaded results.json. Manifest, complete log and 233,439,587-byte model downloaded from R2; torch.load with weights_only=True successfully loaded model state.
- Cloudflare listed zero live trainer instances after completion. One job at a time and four-hour job cap remain enforced.
- Initial smoke failed safely because boot exceeded the original readiness retries. Failure remains visible. Readiness now allows a bounded three-minute cold start within the overall job cap; subsequent full production run passed.

## Remaining operational setup and limits

- Private GitHub repository contains all source; manual production deployment verified. Automatic Cloudflare Workers Builds linkage is not connected: GitHub organization installation configuration requires owner reauthentication (GitHub Mobile/email). No broader permissions granted.
- External alert delivery is not configured. Structured logs and authenticated production checks are available; no alert recipient invented.
- V1 supports directory-labelled image ZIP/local-directory uploads up to 100 MiB (1 GiB extracted). CPU-only, no GPU. Large datasets/epochs may exhaust the approved four-hour cap. No subject-level or near-duplicate detection; inspect leakage and statistical uncertainty before relying on metrics.
- Trainer image is immutable and separate from Worker build. Trainer source changes require a new tested image digest, as documented in README.


## Dataset workspace release 0.3 · 2026-11-12

- Production migration 0012 preserved existing projects and runs. No jobs were queued/running at rollout. D1 Time Travel recovery bookmark was recorded without exporting production contents.
- Published and tested trainer image digest: `sha256:dad4593c2c4ea26cc6bd89495339105e0f9889b0be0672d3e8d823517c5aaa33`.
- Validation: 79 Worker/workspace tests, 51 catalog tests, 31 Python tests, populated migration/FK checks, TypeScript and production build. Local keyboard/mobile checks covered navigation, assignment, archive/restore, interest/rule editing and rule preview.
- Production Kaggle smoke: existing test project `da5e9e2b-4962-46d1-bc55-1d43a3242215` explicitly re-fetched with 100 MiB/20 images/15 minutes. Fetch `279f8517e797e1cf1360cd0ac143b2b7f5eff8a2b4e6123182c249e7569b83c5` completed and automatically created exactly one visible analysis child. The analysis completed with one learning rate, one epoch per fold and a 30-minute bound. Its two-image holdout accuracy was 0.5, displayed as Poor under the existing 80% threshold; this small smoke validates workflow, not predictive quality.
- Both old and new immutable snapshots remained visible. The new 40,524,995-byte ZIP was downloaded through authenticated R2 tooling, passed archive integrity checks, contained 20 images, and matched provenance SHA-256 `2f9c1e55ddb6553bdedbb6996b61c4252468c7a313fe45d42dc928b5627d1313`.
- The local runner ZIP downloaded from the local app and ran the actual Python engine through five-fold selection/refit/holdout on the smoke fixture. The production browser initially blocked a direct download navigation, so the stored artifact was independently verified through R2; download links now explicitly declare download behavior.
- Rules remain disabled until configured by a user. The minute tick reconciles dispatch and shared upload/snapshot migration. External machine authentication is implemented and tested but needs an app-specific Access service credential/policy before external clients can use it.
- Migration 0013 adds ten editable interests requested by Amit, with image-oriented terms, Kaggle/Hugging Face sources and linked AIClub examples. It creates no fetch jobs or automation rules and does not reclassify existing datasets.

### Basis for the ten interests

The grouping is editorial, not an AIClub ranking. It uses [AIClub's interdisciplinary research examples](https://corp.aiclub.world/post/interdisciplinary-by-design-what-high-school-student-ai-research-really-looks-like), [SPIE project examples](https://corp.aiclub.world/post/100-acceptance-to-spie), [COMPSAC projects](https://corp.aiclub.world/post/congratulations-100-acceptance-to-ieee-compsac), [science-fair examples](https://corp.aiclub.world/post/congratulations-to-our-2022-science-fair-winners) and [climate-impact discussion](https://corp.aiclub.world/post/beyond-the-publication-student-submission-shortlisted-for-best-impact-award-at-neurips-climate-2026). Search terms and research directions are our image-classification adaptations. Topic selection and a Good feasibility label do not establish novelty or publication readiness; the blog emphasizes original questions, sound methodology and student ownership.

## Approved API credential · 2026-11-13

- Created the one-year **Feasibility Automation API** service credential and a separate Access application limited to `feasibility.schovia.work/api/*`. The existing staff Google policy remains attached; the wildcard app was unchanged. Secret remains in Cloudflare, not in the repository or logs.
- Enabled the API application's cookie path attribute and Google instant authentication. The client now establishes an API session by top-level navigation, preserves the selected view, and prevents repeated redirects. Machine identities cannot use the browser handoff or register as users.
- Authentication-only code commit `d26e024`, branch `feat/dataset-workflow`, deployed Worker version `73340d78-0168-4a7d-a700-d7d1ab36eae0`. Trainer image, database, and automation rules were unchanged in this release.
- Validation: TypeScript, production build, and 85 Worker/client tests passed. Live authenticated machine overview returned 200 with the expected JSON shape; `/api/me` and `/api/auth/complete` returned 403; the UI root returned 401; anonymous API requests redirected to Access. Checks did not follow redirects or log credentials. Staff browser sign-in completed automatically and returned to Get datasets with all ten interests visible.
- Feature deployment was paused at this stage pending reconciliation. Work was preserved in the draft PR; the coordination reply could not be delivered because the originating thread was unavailable to the messaging tool. The subsequent authorized release is recorded below.

## Reconciled full release · 2026-11-12 (Pacific)

- Fetched all remote branches and confirmed both local and remote main histories were ancestors of the feature branch. No additional repository worktrees, divergent branches or uncommitted changes were present. Preserved the feature branch and all earlier commits; merged PR #1 into `main` without squashing.
- Closed two compatibility gaps: legacy project creation/source edits now reserve source identities for discovery deduplication; interrupted daily decisions retain download and analysis reservations across overlapping rules. Regression tests cover both, including archive exclusion and resumed dispatch without double counting.
- Added the concise root documents ProductMRD.md, EnggDesign.md, Deployment.md and Troubleshooting.md. Refreshed stale queue/upload guidance and regenerated Cloudflare bindings.
- Passed 87 Worker/client tests, 51 catalog tests, 31 Python tests, populated migration/foreign-key validation, type checking, build and deployment dry run. Python HTTP tests required normal loopback socket permission. Production had no pending migrations or active jobs before release.
- Deployed merged build `aa06c6e` as Worker version `a5afece0-c219-4804-934f-c91ce0dae272`. The existing tested trainer digest and database were retained. Cron reconciliation remains active; no daily rules are enabled.
- Live browser verification: staff sign-in, all five pages, ten interests/two enabled providers, four stored datasets with independent Good/Poor/Unknown results, activity/overview and retained run history. An unsaved daily-rule preview correctly proposed five downloads with automatic analysis and zero existing analyses; it was cancelled without creating a rule or work.
- Downloaded and integrity-checked the production local-runner ZIP and a stored 20-image upload through the app. The runner's snapshot identity/checksum matched the recorded Kaggle snapshot. Browser-tool retrieval of that larger 40 MB ZIP timed out; its stored bytes/checksum had already passed the earlier R2 verification recorded above. No trainer code changed in this release, so the prior bounded live fetch → analysis evidence remains applicable.

## Pool, summaries and URL imports · 2026-11-12 (Pacific)

- Deployed code `83d7de8`, Worker `5fb9ffe7-a26c-4f13-898f-03d463df7355`, with the existing trainer image. Additive migrations 0014/0015 supply job claims, finish timestamps and execution mode.
- The shared pool has three stable DO slots. The legacy singleton analysis remained running through deployment; live D1 verification showed it plus two distinct claimed pool slots. Atomic claims prevent duplicate starts across concurrent dispatch; abandoned startup claims fail explicitly after ten minutes. Completion wakes idle capacity.
- Dedicated URL imports use a separate DO per operation; their automatic analysis child inherits dedicated mode. Live verification showed a dedicated import fetching concurrently with three occupied pool slots, then a successful 40-image/four-class snapshot (3,416,068 bytes) and automatic dedicated analysis despite archival. Snapshot SHA-256: `1d0d8c73919234e2fc49e56f6bf31eaed7cdfb6d98e56983698690a203f4565a`. The bounded coffee dataset check uses 250 MiB/40 images/15-minute fetch and one learning rate/one epoch/15-minute analysis.
- Daily/monthly Activity summaries were checked in the browser against full-database completed/failed counts. Counts represent terminal operations, include archived history, distinguish fetch/analysis, and use UTC finish dates. Legacy timestamps use the recorded final update when a finish timestamp is unavailable.
- All four existing release smoke datasets were archived at the user's request. The new dedicated verification dataset was also archived after acceptance; its requested chain continues. Live aggregate verification confirmed five smoke records, all archived.
- Passed 95 Worker/client tests, 51 catalog tests, 33 Python tests, migration checks, TypeScript and production build. Tests cover three-slot admission/refill, concurrent claims, startup recovery, monthly/day boundaries, archived history, URL validation, idempotency and dedicated analysis handoff.
- Automatic review initially required explicit main-branch publication authorization. Amit subsequently authorized working directly on main and pushing after tests pass; the project workflow and complete release gate now record this instruction.

- Expanded regression coverage for real D1 claim races, simultaneous URL submissions, dedicated handoff after archive, repeated completion timestamps and R2 artifact persistence recovery. `npm run validate:release` now gates pushes on all Worker/client, catalog, migration, build and Python checks.

## Daily usable inventory and student assignment · 2026-11-12 (Pacific)

- Deployed `941e6db`, Worker `6d0debc9-d61c-4119-aa9c-f81ea891e545`. All 186 tests passed (102 Worker/client, 51 catalog, 33 Python), plus type checks, migration checks and production build.
- Assignment now accepts a free-text student name (trimmed, case-preserving, maximum 150 characters); no student account is required. Details and bulk actions provide explicit Assign/Unassign. Existing assignment values remain intact, and legacy email payloads remain compatible. Browser verification assigned and unassigned a synthetic student on an archived smoke record.
- Added usable-inventory rules alongside existing outstanding-work rules. Ready usable means completed Good, unassigned, non-archived datasets with stored bytes. Below threshold, request the daily download cap and automatic analysis; at threshold, skip. Existing backlog does not suppress this condition. First scheduled date prevents an after-hours setup from running immediately.
- Enabled ten audited, schema-validated rules, one per saved interest: 08:00 America/Los_Angeles starting November 13, threshold five, one successful download, three attempts and one automatic analysis per local day. Existing shared-pool limits and fetch defaults apply. D1 and browser checks confirmed all ten configurations and zero premature executions.
- Live Healthcare preview showed one ready usable dataset and one planned new download/automatic analysis. Regression tests cover equality at five, assignment/archive exclusion, backlog independence, first-date scheduling, daily idempotency, Unicode student names, bulk partial outcomes and assignment-driven inventory changes.

## Good defaults, project ideas and dedicated recovery · 2026-11-13 (Pacific)

- Deployed code `04d4933`, Worker `fdc3140f-cb28-423c-9853-b03e5067bdcd`, and pushed main. Release gate: 110 Worker/client, 51 catalog and 35 Python tests, populated migrations, TypeScript and production build. The exact recovery image also passed all 35 Python tests with networking disabled.
- Datasets opens with Good selected; All datasets remains available. Submitted ten category-specific batches, each targeting one validated new download with three attempts and automatic feasibility. Attempt/search limits remain explicit; a category is not counted successful merely because its request was accepted.
- Applied additive migration 0016. Generated three versioned study plans per current Good analysis, including science fair and publication-oriented designs; backfilled ten existing Good datasets (including archived records), with zero missing at verification. Suggestions are deterministic proposals from name/subject, not validated novelty or scientific suitability. Live DRIVE Details displayed all three plans.
- Failed imports exposes file/byte failure history, original limits/logs, full totals and per-attempt eligibility. Manual retries use dedicated per-run trainers and automatic analysis outside the shared pool. Tests cover queue outages, stale/concurrent submissions, idempotency, archives, invalid controls, anonymous denial, snapshot propagation and local-runner settings.
- Kept the base image unchanged. Published recovery image `sha256:c6b2e1f649ca69af0ee72344daaa329b6f0c4e471ea12bd56b6875429a55166b`; Docker upload lost its connection, so the documented Skopeo fallback published it. Temporary registry credentials were removed afterwards.
- Live bounded recovery: Banana Disease Recognition Dataset, fetch `recovery-eb993d7fd70f816f5ae8766340549217a6632ca8fb4c5cae027089d902c89992`. Selected 100 of 3264 validated images, one learning rate/epoch, five-minute fetch and analysis budgets, 2 GiB snapshot override. Fetch completed and automatically queued a dedicated analysis while all three pool slots remained occupied. Downloaded the 34,335,245-byte snapshot, verified ZIP integrity and SHA-256 `a2ac3abded42101fb1611d8712f90b38c4f309ecef648c89f8146ef6e17bbab1` and sampling/limit provenance. The dedicated analysis completed with Poor / 50% holdout accuracy and no project ideas, correctly respecting the Good-only gate. This small 100-image, one-epoch run verifies the workflow, not dataset quality.
- Desktop, keyboard activation/editing and narrow mobile browser checks passed; shortened a button to remove mobile overflow. Production retry acceptance and Good dataset Details were verified in the browser. Existing release-smoke records remained archived.
- Earlier direct Worker uploads returned Cloudflare HTTP 500/10013; staging a version succeeded but promotion returned 10002. Later direct releases succeeded without credential or security changes; underlying cause was not provided by Cloudflare.


## Throughput review release — 2026-11-13

- Code: `b93e852`; deployed Worker `b9413eb4-84e1-409a-939b-7eed161240ce`.
- Release gate passed: 121 Worker/client tests, 51 catalog tests, 35 Python tests; TypeScript, populated migrations, production build and Wrangler dry run passed.
- Regression coverage: concurrent dispatch/restart with three analysis + two fetch slots, preserved legacy singleton occupancy, waiting/broken batch fairness, metadata-size skips/unknown sizes/overrides/exhaustion, full progress totals vs bounded rows, archived work, unique learning-rate fold counts and Access authentication. API rejects epochs above Python's 20-epoch ceiling before admitting new work.
- Browser: Good remains selected by default while pipeline counts remain visible; keyboard Enter opens Live pipeline and advanced controls. Narrow mobile layout measured 300 CSS pixels with no document overflow; tables retain local horizontal scrolling. Extraction/snapshot defaults remain 1024 MiB, transfer 20480 MiB, images 10000 and fetch 30 minutes. Temporary viewport reset.
- Live: all three existing analysis run IDs, trainer slots and claim timestamps survived rollout. Previously queued Sign Language Gesture Images and Wheat Plant Diseases started on two distinct new download slots while all three analyses remained running; no dispatch retries consumed. Existing trainer image digests unchanged; no migrations or rule changes.
- Live successful handoff: Photovoltaic system thermography fetch `fda72b16-92e9-486d-a743-caf7237f44ab` completed and created exactly one queued child `analysis-fda72b16-92e9-486d-a743-caf7237f44ab`. Its R2 ZIP was downloaded and verified: 49,897,718 bytes, SHA-256 `f37340c3d4ca12c7172f0edf53efc08c3d8a8c55a895e11c4f252e5e4cfb98ef`, ZIP integrity passed. Analysis waits normally behind the existing three jobs; no completion/Good outcome is claimed for it yet.
- Current Good suggestion coverage: zero missing current-run suggestion sets, including archives. No new smoke dataset or production rule was created for this release; verification used already-requested work.

## Expert workflow release — 2026-11-13

- Code `7aa406b`; Worker `0841bf8c-5a68-44be-a708-0e745d494cc9`. Applied additive migration 0017; pre-migration bookmark `00000009-00004c01-00005122-b6cda0e9ef60dd4a8ba0b2430f8308e4`. Trainer images and schedules unchanged.
- Release gate passed: 132 Worker/client, 51 catalog and 35 Python tests (218 total), TypeScript, populated migrations, production build and Wrangler dry run. New regressions cover discussion persistence, authentication, bounded inputs, idempotent retries, concurrent turns, provider failures without orphan messages, context isolation/pagination, ready inventory, all-failure history and stale/archived analysis retries.
- Local browser: Good default; shortlist survives filtering/navigation; comparison and student assignment; area inventory/below-five shortcut; focused retry controls; keyboard AI send and retained draft after failure. Mobile details/retry controls checked; viewport reset. Tables scroll locally with pinned action columns.
- Live staff-authenticated discussion on DRIVE (`87b643ec-787b-412c-893d-c0d43813a694`) returned a contextual answer and survived reload. D1 confirms one saved turn. No student assignment or dataset contents entered AI context.
- Live dataset download: 16,271,603 bytes, 101 ZIP entries, integrity passed; SHA-256 `3258d286bffc6859ccfe27be8f672fea9846264f681aed36264539522db603cf` matches its snapshot. Training-code packaging tests passed; browser automation could not verify its download (`ERR_BLOCKED_BY_CLIENT`), so no live training-kit download success is claimed.
- All three active analysis IDs, slots and original claim timestamps survived rollout. No new production fetch/analysis or rule execution was requested. Live UI showed ten active Good datasets. Screenshot: `/tmp/feasibility-expert-live.jpg`.

## Cost controls · 2026-11-14

- Added adaptive balanced sampling (1,000 training images → default 2,000-image sample), subject-evidence discovery filtering, provider metadata/schema/size preflight, and conservative smaller download-instance selection. Current Good threshold, ResNet-152, five-fold selection, and one final holdout evaluation remain.
- Regression coverage includes irrelevant OCR/Astronomy matches, skipped-source reservations/attempts, explicit imports, metadata outages/redirects, unsupported schemas/tasks, known/unknown sizes, resource overrides, preserved old configs, both adaptive stages, deterministic/disjoint holdout, local-kit thresholds, and expanded progress totals.
- Exact economy image passed all 39 Python tests with networking disabled. Controlled local amd64/QEMU download benchmark: same Braille source, 1,016,550 transferred bytes / 1,451 validated images / 26 classes. 1 CPU + 6 GiB: 7.223 s wall, 6.594 CPU-s, 81,223,680-byte peak RSS. 4 CPUs + 12 GiB: 7.312 s wall, 6.729 CPU-s, 81,235,968-byte peak RSS. Single paired measurement; not a Cloudflare billing or broad workload guarantee. Source normalization is single-process; this supports the conservative small-download policy.
- Final release gate: 143 Worker/client tests, 51 catalog tests, 39 Python tests; TypeScript, populated migration validation, build, generated bindings and deployment dry run passed. Published immutable economy image `sha256:e2eb7ab9ac30fd185f47fb4591dee3f9f9002130def4340e4059b8b64bdd08b0`. Base/recovery digests unchanged. Registry transfer succeeded through serial Skopeo with precomputed digests after Docker/parallel uploads lost their connections; temporary registry credentials removed.
- Deployed implementation `1e82a7c` as Worker `6f6fbf4c-285d-433b-bc10-49950a7dbe07`. All three pre-existing analyses retained their IDs, running status and trainer claims across rollout.
- Live archived Beans fixture: fetch `import-fetch-93557c24bedef1e96b049b3eb5ae8254d60367b9572fb76d10a02a916c4610da` selected `standard-2` from 179,978,834 provider-reported bytes. Fetch completed in 20.754 s (12.783 CPU-s; 259,223,552-byte peak RSS). Stored 30 balanced images, 15,599,772-byte ZIP; SHA-256 `846d0916bac2468b3e54d1664da2e9213f132684a1813592dbe2c78f31be5e6a`. Browser snapshot and local-kit downloads passed ZIP/checksum/config checks.
- Automatic dedicated analysis `analysis-import-fetch-93557c24bedef1e96b049b3eb5ae8254d60367b9572fb76d10a02a916c4610da` completed at 17:29:18Z, 27 training / 3 holdout images, 33.3% / Poor. One rate/epoch and five-minute budgets intentionally bounded verification; this is not a dataset-quality benchmark. Fixture was re-archived during analysis and the chain completed correctly.
- Browser verified new 2,000-image/default adaptive controls, full-mode override disables expansion cap, keyboard focus traversal, and 390×844 mobile layout without horizontal overflow (375 px page width). Final follow-up makes preflight events visible at cursor 0 without colliding with startup failures, and aligns methodology text; full release gate passed again with 233 tests.

## STS categories — 2026-11-15 UTC

- Reviewed the 2026 STS scholar list. Added Cybersecurity & image forensics (authenticity/stegomalware inspiration) and Earth observation & urban geography (urban heat/Sentinel-2 inspiration). These are image-classification adaptations, not reproductions of the scholars' methods. Other topics overlap the existing ten areas.
- Migration 0018 is additive/idempotent, preserves edited interests, audits each seed once, and starts no jobs. Pre-migration Time Travel bookmark: `0000000c-00003f89-00005124-fcd9ae0204e0bacad5a9441bc326e24a`. No active runs existed at rollout.
- `validate:release`: 144 Worker/client tests, 51 catalog tests, 39 Python tests; typecheck, populated migration checks and production build passed.
- Commit `eacf1d3`, Worker `e9dc960a-2949-4c77-a37e-66377087532b`; authenticated Find datasets shows all twelve categories. Trainer image/config unchanged.
- User-authorized replenishment began after rollout: ten separate batches, each targeting its category's deficit to two Good datasets (15 initial downloads total). Downloads are not Good results; failed/Poor analyses need replacements. First live satellite snapshot automatically queued analysis. Additional public HF sources were checked for supported classification metadata before targeted imports.


## Extraction, feature screening and six analysis slots · 2026-11-15

- `validate:release`: 148 Worker/client, 51 catalog and 53 Python tests (252 total); TypeScript, populated migration validation and production build passed. Exact release image passed all 53 Python tests with networking disabled.
- Regressions cover six simultaneous admissions and refill without replacing original claims, duplicate dispatch, source metadata/task rejection, CSV conflicts/ambiguous paths, selected-only ZIP/Parquet extraction, unsafe unselected archive paths/symlinks/compression ratios, deterministic sampling, holdout isolation, complete-trial fallback, inspection/deadline accounting and local-runner compatibility.
- Real Beans source import under local amd64 emulation retained 300 balanced images. The intentionally bounded five-minute analysis stopped before complete CV and produced no successful result; emulation performance is not a Cloudflare timing benchmark. Native live verification is recorded below.
