# Image feasibility trainer

Cloudflare Containers runs CPU PyTorch separately from the Worker request runtime. Official ImageNet ResNet152 V2 weights are downloaded and SHA256-checked at image build time. Production containers can disable outbound Internet; pull mode needs none. All model parameters are fine-tuned; batch-normalization statistics stay frozen for small batch stability.

## Dataset contract

Upload a ZIP with category directories, optionally below a shared wrapper and/or train/test/validation/foldN directories. CLI also accepts a local directory. Labels are the first category directory after ignoring split/fold names. Flat files with CSV labels are intentionally rejected as ambiguous. Supported images: JPEG, PNG, WebP, BMP, TIFF, GIF, PPM/PGM (first frame for animated formats). At least two categories and ten **unique, decodable** images per category are required. Exact decoded-image duplicates are removed before splitting; conflicting labels fail. Near duplicates and subject overlap cannot be inferred reliably. Existing split/fold and group boundaries are ignored with a logged warning.

ZIP limits: 100 MiB compressed, 1 GiB extracted, 100,000 entries, 100 MiB/file, 40 million image pixels. Absolute paths, traversal, symlinks, duplicate paths and excessive compression ratios are rejected. Inputs are never executed.

## Experiment

Deterministic seeded downsampling to smallest category, then stratified holdout (10% per class rounded up, effective ratio logged). Five stratified folds are generated once from the remaining training partition and reused for each learning rate. Every model starts independently from ImageNet weights. Highest mean validation accuracy selects the rate (ties: smaller learning rate), followed by fresh refit on all training images and a single final holdout evaluation. No holdout access during selection. Logs include loss per epoch, per-fold accuracy, macro/micro/weighted precision/recall/F1, per-class support and confusion matrices. Small holdouts require cautious interpretation.

## Container pull protocol

1. `PUT /dataset` with Content-Length and ZIP body (internal Worker binding only).
2. `POST /run`: `{ "runId": "uuid", "pullMode": true, "config": { "learningRates": [0.0001,0.001,0.01], "epochs": 3, "seed": 42, "maxRunSeconds": 14400 } }`.
3. Poll `GET /status` and `GET /events?after=0`. Event sequences start at 1, cursor is exclusive. Events are `{sequence,event}`, response includes `nextCursor`. Retrying same runId does not restart a run.
4. After terminal status, drain remaining events; download `GET /artifacts/{model.pt,manifest.json,results.json,log.jsonl}` to durable R2 storage. Status includes final result or failure error.

A parent subprocess watchdog kills training at the configured wall-clock maximum (default/hard max four hours). Container staging is ephemeral and is replaced on next upload; Worker must durably save logs and artifacts before destroying it. The Worker must handle container termination/interruption explicitly, prevent parallel billing runs, and stop container resources after export. The service is not safe to expose publicly without the Worker authentication boundary.

Optional push mode uses bearer-scoped HTTPS dataset/callback requests and PUT artifact uploads; it requires CALLBACK_ALLOWED_HOST, rejects redirects, and retries callbacks with stable eventId. Production uses pull mode so Access never blocks callbacks.

## Local usage and tests

Python 3.11: `python -m venv .venv && .venv/bin/pip install -r requirements.txt`.

`python cli.py /path/to/dataset --output /path/to/results --epochs 3 --learning-rates .0001 .001 .01`

`python -m unittest discover -s tests -v`

The full protocol test injects a tiny model for speed. A separate real ResNet152 forward/backward smoke test verifies architecture execution but is not a completed pretrained dataset experiment or Cloudflare end-to-end test.

### Verified implementation checks (2026-11-12)

All 13 Python tests passed on Python 3.11/macOS CPU. In addition, a complete real ImageNet-V2-pretrained ResNet152 experiment ran locally on 20 synthetic RGB images (two classes, ten unique images each), one learning rate (0.001), one epoch per fold: all five folds, selection, fresh refit and untouched two-image holdout finished and model/manifest/log/result artifacts were written. Holdout accuracy was 0.5; this fixture tests execution, not real-world predictive quality. This does not establish Cloudflare deployment/runtime performance. The automated fast protocol test covers multiple learning rates; the real-model smoke used one rate to bound CPU work.
