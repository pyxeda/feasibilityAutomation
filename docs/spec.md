# V1 design and release gates

Goal: preserve complete source crawler/catalog functionality within Schovia's single-Worker architecture, then provide leakage-aware image feasibility automation. Non-goals: GPU training, arbitrary server filesystem paths, arbitrary custom models, automatic dataset downloads, production accuracy guarantees, and inferring subject-level leakage.

Component | Identity | Dependencies | Checks
---|---|---|---
Access middleware | verified JWT issuer/audience/email | existing wildcard application | signed token, expired token, dev denial, CSRF origin
Catalog Hono router | shared authorized staff | D1/Drizzle, bounded source fetch | original 51 tests + route validation
Run routes | creator email from JWT | D1 and R2 | ownership, validation, idempotent start, failure handling
Trainer singleton | internal queue only | DO alarms, Container | one active job, timeout, crash, log drain
Python engine | internal only | PyTorch/Pillow/sklearn | splits, duplicates, ZIP traversal, CV/refit/holdout, metrics, ResNet smoke
UI | server authoritative | REST and poll | both tab groups, repeated actions, errors and history

R2 keys: runs/<uuid>/dataset.zip; runs/<uuid>/events/<sequence>.json; runs/<uuid>/{model.pt,manifest.json,results.json,log.jsonl}. D1 logs index immutable events. Model selection is by mean fold accuracy, not holdout leakage or an unusually lucky fold. Seed/folds remain fixed across LR candidates. ImageNet pretraining, augmentation, rounding and dedup behavior are logged.

User approved CPU standard-4, one job at a time, four-hour limit, approximately $1.61/job compute plus small platform/storage costs on Nov12 2026. The singleton ID is inaccessible to clients and hard-coded in queue consumer; modern DO-managed containers do not support max_instances configuration. No runtime public networking. Python subprocess plus DO alarm independently enforce timeout.

Release gates: JS typecheck, migration integrity, source catalog and Worker integration tests, Python safety/protocol tests, real pretrained ResNet execution, production build, dependency audit, authenticated UI, live queue/container/R2 artifact workflow, remote commit verification. Any unavailable gate must be reported as unverified, not passed.
