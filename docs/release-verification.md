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
- Further feature changes and deployments are paused pending reconciliation with the other implementation. Work is preserved in the existing draft PR; the coordination reply could not be delivered because the originating thread was unavailable to the messaging tool.
