# Feasibility Automation — product

Shared workspace for staff to find image-classification datasets, screen feasibility, and assign promising projects for student competition/research work. A Good result is a configurable baseline score, not evidence of novelty or publication readiness.


Reviewed Automator projects carry an editorial Good, Weak, or Failed publication decision separate from technical quality. Good projects show a feasibility report, dataset folder, and target venue. Existing staff records and assignments are unchanged.

## Workflow

| Page | Purpose |
|---|---|
| Datasets (home) | Defaults to Good datasets; search/sort/page through stored datasets; filter analysis state, quality, assignment, subject and archive. |
| Import dataset URL | Download a specific public ZIP or provider repository and automatically analyze it using dedicated temporary trainers outside the shared pool. |
| Get datasets | Choose interests/sources and a successful-download target; download → automatically queue feasibility. |
| Sources & interests | Edit shared search terms, provider searches/repositories, public ZIP URLs and default limits. Twelve editable interests: ten AIClub-derived areas plus STS-inspired image forensics and Earth observation. |
| Activity | Operation outcomes/errors and dataset links; Overview groups datasets; Daily / monthly summary counts completed/failed fetches and analyses by finish date (UTC), including archived history. |
| Automation | Preview, save, enable/pause and run daily replenishment/analysis rules; inspect execution history. |

Dataset details expose provenance, settings, results, artifacts and run history. Actions: download snapshot/local runner, cloud analysis, assign/unassign and archive/restore; bulk actions report per-dataset conflicts. Archive hides normal results and excludes future automatic work; already requested chains finish. Stored uploads and results are shared with authenticated staff. Assignment does not change access.

## Rules and boundaries

- Search connectors: public Kaggle and Hugging Face. Saved repositories and public HTTPS ZIPs identify specific datasets; arbitrary sites are not searchable connectors.
- Fetch defaults: 10 validated successes / 30 attempts; maxima 50 / 150, plus 30 metadata searches per batch. Failed downloads consume attempts and can be replaced. Analysis failure does not undo a successful download.
- Per-dataset defaults: 20 GiB download budget, 2,000 images, 30-minute fetch, 80% accuracy threshold. Advanced controls expose separate source-file, extraction and snapshot budgets (1 GiB defaults, up to 4 GiB); dedicated recovery supports larger transfer/image caps. Four hours per job; browser uploads remain 100 MiB. Six analysis CPU slots and two independent download slots, no GPU.
- Download, analysis, Good/Poor/Unknown, assignee and archive state are separate. Failed analysis is Unknown and requires manual retry; earlier runs remain available.
- Daily defaults: disabled, 08:00 America/Los_Angeles, outstanding target 10, download cap 5, attempt budget 15, total analysis cap 10. New downloads reserve analysis slots; remaining capacity processes existing unprocessed datasets oldest first. Run now uses the same daily allowance.
- Local runner uses the same Python engine; dataset download is separate and local results are not uploaded.

Advanced navigation retains metadata catalog, Feasibility check, experiment runs, methodology and infrastructure checks. Old project/run links and APIs remain compatible. Zenodo and UCI support public image-classification ZIP discovery. Future connector candidates: OpenML and TFDS/Torchvision.

Student assignment is free text (up to 150 characters), with explicit Assign and Unassign actions on details and bulk selections. It does not require a student account. Ready usable inventory means completed, Good, unassigned, non-archived datasets with stored bytes. Usable-inventory daily rules fetch up to their daily cap when below the threshold; these are independent of the older outstanding-work rules.

Good dataset Details includes three reproducible study suggestions: science fair, publication-oriented benchmark and applied prototype. These are proposals based on name/subject, not claims of novelty or suitability; users must verify labels, license and study design.

Failed imports lists file-count/byte-budget attempt history, original limits and logs. Users can override limits and start a dedicated download → analysis chain; archives must be restored and newer work prevents retrying stale attempts. Normal fetch defaults stay 20 GiB, 2,000 images and 30 minutes.

Pipeline progress remains visible on the Good view; Activity → Live pipeline shows running/queued work, completed validation folds and recent failure reasons. Metadata search prefers smaller known archives within a page and skips reported sizes above the transfer budget without consuming download attempts; unknown sizes remain eligible. Explicit URL imports can override these choices.

Expert workflows: Find datasets shows ready/in-progress counts per area. Select across filters, compare up to four projects, assign a student, and download dataset/training code directly. Details separates ideas, shared AI discussion, results/logs and settings. Plans, deliverables and local-run instructions stay visible; discussion is available only in the dataset’s Discuss with AI tab. Issues includes all current failures, with history and direct retry/inspection actions.

Cost controls: new analyses screen up to 1,000 balanced training images once, select the best hyperparameters, then fit the final model on that sample. Holdout is reserved once and evaluated once. Advanced settings allow full-snapshot training. Search imports require subject evidence; explicit URL imports bypass relevance filtering. Metadata checks reject unsupported classification schemas/tasks and known oversized sources before dataset download. Small known downloads use 1-vCPU/6-GiB containers; unknown/large/heavy imports retain 4-vCPU/12-GiB.

Fast screening: new work uses frozen ResNet-18 features and a ridge classifier, with five-fold selection and one untouched holdout evaluation. Reserve 30% of analysis time for final evaluation; No second sampling/validation stage. Full ResNet-152 remains an explicit option. Results identify the protocol. ZIP/Parquet imports sample before materializing images; ZIPs accept class folders or explicit CSV image-path/label manifests. Source file/row, image, byte, path and duplicate-label checks still apply.

Dashboard: category rows; Unassigned good, In progress, Unprocessed, Failed, Poor, Assigned good and Archived columns. Each dataset counts once. Nonzero cells and totals open paginated dataset lists; zeros are plain text. Larger text, grayscale count shading, sticky headers/category labels and totals improve scanning; names open details. Includes empty configured categories and legacy subjects.

Progress shows live approximate time remaining for running analyses, refreshed every five seconds. Queue/startup and unmeasured download phases show no numeric estimate; estimates are for the current operation only.

New analyses can earn one extra base time budget after more than half of planned validation folds finish and a complete five-fold trial averages within 5 percentage points of the Good threshold (75% at the default 80%). Maximum total analysis time is eight hours. Holdout results never determine continuation. Progress labels the estimate “ETA remaining” and shows “Time limit extended” when earned. Existing active runs retain their original watchdog.

Dashboard is the home page. Poor drill-downs show measured accuracy and audited Mark Good/Undo override. Failed drill-downs show causes with editable limit recovery or analysis retry; In Progress shows ETA remaining and the last completed milestone.

Dashboard excludes Release Smoke projects and the exact categories Release verification, Agriculture, and Animals from rows, totals and drill-downs. Agriculture & food security remains included; records and interests elsewhere are unchanged.

Research: every current Good result (including manual promotion) receives asynchronous publication research. Publications shows the summary, covered topics, reported future work, found papers, dataset-use evidence, mentions, related work and search coverage. Discuss with AI shows covered topics, reported future work, candidate gaps/novelty, a link to Publications and a downloadable Codex experiment brief. Search coverage is bounded, not exhaustive; novelty remains unverified. Dataset tables show modality and clickable primary metrics; Details links to the original source and readable per-class metrics/confusion matrices. The current engine supports images and accuracy, not tabular regression.

Sources: Zenodo and UCI are selectable provider searches alongside Kaggle and Hugging Face. Only public, unambiguous image-classification ZIP candidates enter the existing validation pipeline; tabular CSV analysis is unsupported. Dataset lists, comparison and details show validated sample counts and stored ZIP size in decimal MB/GB. Good results receive separate App idea and conditionally applicable Hardware idea tabs; concepts do not imply deployed or validated hardware. Navigation labels are Dataset Auto Crawler and Feasibility check; old routes remain valid.

### Object detection feasibility

A separate Object detection workspace recommends a feasibility profile from a local ZIP, CSV or folder by inspecting sampled labels and dataset layout; inspection does not upload data or start a job. The classification form routes positively identified detection, segmentation and tabular inputs out of classification. Ambiguous detection evidence stays advisory. The box-detection kit supports YOLOv8n, YOLO26n and YOLO26s on an operator-managed machine, reproducible preflight, bounded validation-only pilot, and checkpointed full evaluation with an independent test. COCO box layouts can be recognized but must be converted to YOLO text labels for this runner. Local detection receipts show split counts and detection metrics; they do not become completed library records automatically. No hardware metrics are inferred. Existing cloud classification, remote import and CSV workflows remain separate.


Completed Studies records the study performer and optional TIE estimate in months at intake or through Edit details. This does not change the separate dated novelty review or assignment. Staff can optionally notify internal mailing lists by email, without creating workspace accounts for the groups.

### Permanent feasibility project IDs
The Completed Feasibilities library keeps historical IDs as entered; newly registered reports get a permanent PRJ ID unless a staff member links a reservation or a legacy ID. Staff can reserve IDs in batches of 50. The report, dataset and related resources are listed under the same ID. Threshold-passing native image-classification exports receive an ID without changing their access or publishing them into the shared study library. An external report can be linked as a Google Doc or uploaded as plain text/Markdown; report links retain their original permissions.
Search combines title, domain, summary, keywords and resources with novelty-window (TIE months) and target submission deadline filters. Keyword extraction uses the provided report text and metadata, not a network fetch. Updates can append attributed comments. The default group email is link-only; the sender can explicitly include details after previewing recipients and content. This never grants access.

Check Feasibility has a mentor-idea mode for supported public image classification. It records the original hypothesis and credited proposer separately from the signed-in submitter. Global Dashboard search includes the proposer.

### Mentor review rounds

Public mentor submissions accept original research text and a proposer name. Image studies use the existing trainer; bounded direct CSV classification uses the dedicated CSV evaluator with identical five-fold and holdout splits across a baseline and scaling variant. A data URL is evidence, not an instruction or authorization to access private content. Non-final verdicts are listed under Needs publication review. The submitting account can request another round with comments or accept a terminal verdict; the original idea and earlier runs are kept. A Good classification still requires independently verified evidence and the catalog's publication and artifact checks. Arbitrary datasets, grouped/regression pipelines, and arbitrary experimental code are not supported by this release.

Mentor image feedback routes lower-compute, grayscale, and lower-resolution requests to bounded matched experiments. Show the baseline and variant accuracy, single-image CPU latency, and serialized size. These are compute proxies, not power measurements. Unsupported image suggestions do not rerun the unchanged baseline; explicit dataset repair and baseline repeats stay available.

## Self-directed mentor checks
\nOn a supported first submission, the system inspects the input, performs auditable bounded repairs, runs the applicable matched baselines without a comment, and records an evidence-based provisional decision. It never equates fast inference, a strong baseline, or unexecuted proposals with a Good publication verdict.
