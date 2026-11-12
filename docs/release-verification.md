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
