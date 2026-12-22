# Trainer protocols

New app runs default to `trainingProtocol: feature-screen-v1`: frozen ImageNet ResNet-18 embeddings, ridge alpha 1/10/100 selected by five-fold CV, final refit and one holdout evaluation. Embeddings are computed once. A 30% time reserve protects final evaluation. App configs set `expandSample:false`: screen once, select the best alpha, refit on the screened sample, then evaluate holdout. Epochs/learning rates apply only to explicit `resnet152-v1`. Missing protocol retains the legacy ResNet-152 behavior below. Results/checkpoints identify the protocol; scores from different protocols are not directly equivalent.

Public ZIP ingestion selects seeded per-class samples before extracting image bytes. Class folders and UTF-8 CSV manifests (`filename`/`filepath` plus `label`/`category`/`class`) are supported. Paths must resolve unambiguously; unlabeled images are omitted only with a manifest and disclosed. Parquet scans at most 500,000 scalar labels and writes selected images only. Source-entry, row-group, per-file, byte, pixel, traversal/symlink and conflicting-label checks remain; unselected pixels are not validated. Downloads of ZIPs still require the source archive to fit transfer/disk budgets. Local runner input is the normalized snapshot, not an arbitrary source manifest.

# Image feasibility trainer

Cloudflare Containers runs CPU PyTorch separately from the Worker request runtime. Official ImageNet ResNet152 V2 weights are downloaded and SHA256-checked at image build time. Production containers can disable outbound Internet; pull mode needs none. All model parameters are fine-tuned; batch-normalization statistics stay frozen for small batch stability.

## Dataset contract

Upload a ZIP with category directories, optionally below a shared wrapper and/or train/test/validation/foldN directories. CLI also accepts a local directory. Labels are the first category directory after ignoring split/fold names. The legacy upload inspector requires folders; public import additionally supports explicit CSV labels before normalization. Supported images: JPEG, PNG, WebP, BMP, TIFF, GIF, PPM/PGM (first frame for animated formats). At least two categories and ten **unique, decodable** images per category are required. Exact decoded-image duplicates are removed before splitting; all observed copies with conflicting labels are quarantined before a split; the import stops only if too few valid images remain. Conflicting labels on hand-uploaded files still require correction before training. Near duplicates and subject overlap cannot be inferred reliably. Existing split/fold and group boundaries are ignored with a logged warning.

ZIP limits: 100 MiB compressed, 1 GiB extracted, 100,000 entries, 100 MiB/file, 40 million image pixels. Absolute paths, traversal, symlinks, duplicate paths and excessive compression ratios are rejected. Inputs are never executed.

## Experiment

Deterministic seeded downsampling to smallest category, then stratified holdout (10% per class rounded up, effective ratio logged). Five stratified folds are generated once from the remaining training partition and reused for each learning rate. Every model starts independently from ImageNet weights. Highest mean validation accuracy selects the rate (ties: smaller learning rate), followed by fresh refit on all training images and a single final holdout evaluation. No holdout access during selection. Logs include loss per epoch, per-fold accuracy, macro/micro/weighted precision/recall/F1, per-class support and confusion matrices. Small holdouts require cautious interpretation.

Full ResNet-152 analyses may run two folds per learning rate in separate CPU
processes on the existing standard-4 container (4 vCPU, 12 GiB), never in
separate billed containers. Each fold gets two native CPU threads, an
independent model and seed, and only its training and validation rows. The
parent forwards live events, preserves fold-number order in results, and runs
the single final refit and holdout after workers exit. An earned deadline
extension is propagated to the same run; a hard timeout kills the whole process
group. If four CPU cores and at least nine GiB of available memory cannot be
verified, execution stays serial. Set `FEASIBILITY_FOLD_WORKERS=1` to disable
parallelism (also the local runner default). The frozen-feature fast protocol
still extracts each image once and runs its small ridge fits serially. Wall-time
savings depend on CPU utilization and I/O; two workers do not mean half the
total training time.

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

## Public-source ingestion

`POST /fetch` starts a separate, public-only download job using the same status/event/watchdog protocol:

```json
{"runId":"uuid","pullMode":true,"source":{"provider":"huggingface","repository":"AI-Lab-Makerere/beans","imageColumn":"image","labelColumn":"labels"},"limits":{"maxDownloadBytes":262144000,"maxImages":30,"maxSeconds":3600}}
```

`provider` is `huggingface` or `kaggle`; repository is `owner/name`. Optional Hugging Face fields are `revision`, `subset`, `imageColumn`, `labelColumn`. Only public datasets are supported. Gated/private datasets or terms/login requirements stop with an explicit error; no credentials, dataset Python scripts, arbitrary image URLs, or remote code are used. HTTPS redirects are restricted to exact official provider/CDN hosts. The coordinator enables Internet for fetching only, then persists outputs and destroys the fetch container before offline training.

Defaults: 20 GiB download bytes, 2,000 images, 30 minutes. Hard configurable limits: 20 GiB network bytes, 10,000 images, four hours; additionally 1 GiB extracted/normalized image data and 1,000 categories. Internal `PUT /dataset` accepts up to 1 GiB for provider-imported ZIPs; the browser upload limit remains 100 MiB. Exceeding a byte/time budget fails the job rather than claiming a partial source is complete. If `maxImages` binds, deterministic per-class sampling (seed 42) is logged explicitly. It requires enough budget to retain ten images per category; this is not biased first-N row selection.

Hugging Face supports embedded-image Parquet with classification labels, public auto-converted Parquet, raw class-folder images, and single ZIP archives. Parquet is preferred when the same repository also has duplicate ZIP copies. Numeric labels use ClassLabel names when available. URL/path-only image references and multi-label columns are rejected. Multiple configurations require an explicit subset; multiple ambiguous ZIP archives require a specific subset containing one archive. Kaggle supports its public dataset ZIP endpoint and class-folder labels, not a separate CSV label mapping. Version/revision and source license metadata are captured; license metadata is informational, not independent verification of use rights.

Fetch artifacts are `dataset.zip`, `fetch.json` and `log.jsonl`. The ZIP contains normalized PNG class directories and `_feasibility_source.json` with original class names, source splits, counts, sampling, revision/version and license metadata. Training restores original category names and re-emits a warning that original splits/folds are ignored. Output status has `result.kind="fetch"`, image/category counts, byte sizes, provenance, warnings and sampling details. Results and artifacts must be persisted before container destruction.

Verified real public smoke on November 12: `AI-Lab-Makerere/beans` revision `27aa014ce09b193e1a6f58112d4a66e0eddb69c5`, 179,981,595 network bytes, 1,295 source images, three classes. With `maxImages=30`, ten images per class were retained in a 15,462,076-byte ZIP; original train/test/validation warnings and provider MIT metadata persisted. This tests ingestion, not model quality or live Cloudflare fetch execution. A real public Kaggle smoke also passed: `samuelcortinhas/cats-and-dogs-image-classification` version 4, 67,572,383 network bytes, 697 unique decodable images in two categories, sampled to ten per category; output ZIP 39,352,151 bytes. Provider CC0 metadata and original train/test warning were preserved. Public availability can still change.

Auto-converted Hugging Face Parquet is marked `convertedParquet: true`; its conversion ref is mutable and is not claimed to match the source metadata SHA. Custom revisions are rejected for this fallback unless raw files are available. Multiple ambiguous ZIP archives are rejected before downloading.

## Public ZIP links and local kit (0.3)

The `zip` provider accepts a public HTTPS URL in `source.repository`, downloads within the same byte/time limits, and normalizes class-folder images. Every DNS answer and redirect must be public; the transport connects to a validated IP while retaining TLS hostname verification. Provider importers retain their existing official-host allowlists. `public_zip.py` must be included in the deployed trainer image. New normalized snapshots record SHA-256 for the downloadable local runner.

The app packages `engine.py`, `local_cli.py` as `run.py`, dependencies, selected configuration, snapshot metadata and instructions. The runner verifies a provided snapshot checksum, supports ZIP/directories, enforces the selected runtime budget, and saves local artifacts without uploading them. `scripts/package-runner.mjs` regenerates the packaged source during builds.

The 20 GiB limit is a cumulative network budget, not a guarantee that a single archive fits. The standard-4 container has 20 GB disk shared by the image, downloads and extracted files. Insufficient disk fails explicitly. Extracted/normalized data retains its separate 1 GiB safety ceiling.

New adaptive configs screen up to 1,000 balanced training images once. `maxAnalysisImages` bounds the initial balanced pool (2,000 including holdout by default). `expandSample:false` disables expanded CV for both protocols; missing flags retain historical local-runner behavior. Holdout is reserved once, excluded from selection, and evaluated once. Set `samplingMode: full` to use all snapshot images. Missing mode retains the historic protocol. Manifest/results include exact sampling and completed trials.

Paired provider directory wrappers such as `RESIZED_DATASET` and `RESIZED_TESTING_DATA` must contain matching class folders. The class folders, not the wrapper names, define labels. For this layout the provider test images are excluded from the normalized training snapshot and are not scored. The current metrics use an internal holdout taken from the source training partition. Ambiguous or incompatible wrappers require explicit labels or separate inputs.
