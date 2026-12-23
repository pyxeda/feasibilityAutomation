# Feasibility Automation — troubleshooting

Start with **Activity**, dataset **Run history**, and **Activity → Overview**. For request failures use the displayed request ID in Worker logs; for training use the run ID and retained R2 `log.jsonl`. Infrastructure checks probe Access/D1/R2 only, not training.

| Symptom | Check / action |
|---|---|
| Sign-in / “Failed to fetch” | Use “Sign in again” or reload. Confirm API Access app retains the staff policy, Google instant authentication, cookie path scoping and the configured API audience. Do not add a bypass. |
| External API returns redirect/401 | Send both service-token headers to `/api/*`; verify expiry, Service Auth policy and exact client-ID allowlist. Do not follow redirects while diagnosing. `/api/me`, browser handoff and UI routes intentionally reject machine identities. |
| Batch below requested target | Inspect attempt failures and stop reason: success, attempt or search budget, or exhausted sources. Targets count validated downloads, not Good analyses. Existing/archived sources are skipped. |
| Queued for a long time | Two download slots and six independent analysis slots serve queued work. Check running work, Cron reconciliation and Queue health. Queue delivery outages retain accepted work in D1. Repeated dispatch failure is explicit; retry after fixing the cause. |
| Fetch fails | Confirm public/supported format, repository/revision/columns, archive layout and byte/image/runtime budget. Gated/private data and arbitrary URLs embedded in datasets are unsupported. |
| Analysis fails / Unknown | Read the error/log: labels, readable images, duplicate conflicts, class count, memory or runtime. Adjust limits/configuration and manually retry. Earlier results remain in history. |
| Missing dataset | Check archive, subject/search filters, Activity and stored snapshot. Failed downloads without bytes are tracked in Activity; Datasets lists stored datasets. Incomplete uploads remain recoverable records. |
| Download unavailable | Verify the snapshot's R2 object and current browser session. Local runner and dataset are separate downloads. Model/results artifacts require a completed analysis. |
| Assignee missing | Enter a student name directly; student accounts are not required. Use Unassign to clear the field. |
| Rule does not run / does not repeat | Check enabled state, local timezone/time, preview, today's execution, outstanding target and caps. Run now consumes today's allowance; failed analyses need manual retry. |
| Local runner differs/fails | Use bundled pinned dependencies, Python 3.11 and matching snapshot/checksum. Initial weight download needs Internet; numerical differences by platform are possible. Local results do not update the app. |

Operational commands: `npx wrangler tail`, `npx wrangler deployments list`, `npx wrangler d1 migrations list feasibility-db --remote`. Recovery procedure: [Deployment.md](Deployment.md). Known limits: CPU-only training, four hours/job, no automatic paid-training retries or artifact deletion, and no external alert delivery.

Missing project ideas: confirm current feasibility is Good and the current analysis completed. Reconciliation fills up to 25 missing sets per tick; check Cron and migration 0016. Ideas remain tied to their originating run and are hidden during retries/Poor outcomes. They are deterministic proposals, not a literature review or publication guarantee.

File-count / byte-budget failures: use Failed imports → Override & retry, adjusting the named transfer, source-file, extracted-data or snapshot limit. Accepted retries start dedicated compute and do not wait for a pool slot. A 100 GiB transfer budget does not provide 100 GiB disk; oversized individual archives can still fail storage checks. Newer/archived attempts explain why retry is disabled.

Good count unchanged: inspect Datasets → Pipeline progress or Activity → Live pipeline. Good filters hide unfinished and Poor datasets; a successful download is not a Good result. Full ResNet-152 training runs five validation folds per learning rate plus final refit, so large datasets may take hours. A quiet event log alone does not prove a hung container. Use reported fold progress and the configured runtime budget.

Provider-size skips appear as `candidate_skipped` in Activity, include reported/allowed bytes and do not consume attempts. Metadata is advisory; use Import dataset URL with explicit limits to try a skipped source. Existing queued jobs and cached candidates without size metadata continue normally. Advanced controls distinguish transfer, source extraction and normalized snapshot limits; selecting fewer images does not shrink the archive that must first be validated.

AI discussion: a failed reply retains the draft; Retry reuses its request key. A concurrent turn returns a conflict; retry after it finishes. Check `project_ai_failed` and the request ID for binding/model failures. Exchanges are shared with staff; AI has metadata/results context, no image inspection or web search. Issues → Open lists current failures; enable history for resolved/archived attempts.

Cost controls: `candidate_skipped` in Activity explains missing subject evidence or incompatible metadata; correct interest search terms or explicitly import a reviewed URL. A `Preflight:` failure occurs before dataset bytes/container startup; inspect provider schema, subset and configured label/image columns. Unknown-size or heavy downloads intentionally retain the larger container. `source_preflight` records the choice; fetched results include elapsed time, CPU seconds and peak process memory (not billed memory).

New analyses screen once, refit the selected hyperparameters, and evaluate holdout. Historical active jobs may still expand and double the fold total. The 2,000-image snapshot default still requires transfer of the source archive or Parquet shards; only selected images are extracted. Choose full-snapshot analysis for a larger study. Existing saved limits remain editable and are not silently changed.

New category empty: confirm migration 0018 and enabled Kaggle/Hugging Face sources, then request datasets. A category seed does not fetch data. Review candidate-skipped reasons before broadening image-specific search terms.

For extraction failures, retry with the new fast-screen protocol to use sampling during import. CSV labels require filename/filepath and label/category/class columns with exact unambiguous relative paths. Detection/segmentation sources need an explicit classification subset; conflicts are never silently repaired. Fast-screen timeouts before a complete validation trial remain failures; final evaluation retains a reserved time budget. Historical runs are not rewritten.

Dashboard Unprocessed means no current completed result or active/failed operation. Failed includes download and analysis failures; drill-down shows the error. Archived overrides other states; totals include archived records. Counts refresh every five seconds; modal lists load on open/page change, so concurrent completions can change a count between views.

ETA: Estimating means insufficient timing data; Re-estimating means the previous projection elapsed; Finishing means computation ended and artifacts are being saved. Neither is a heartbeat or a failure signal. The time-limit warning compares estimated completion with the configured budget, without truncating the estimate. Legacy expansion ranges can narrow after the sampling decision.

“ETA remaining” estimates time from now, not total elapsed duration. “Time limit extended” means >50% of planned validation folds and a complete trial within 5 points of the Good threshold earned one additional base budget (maximum eight hours total). No extension for downloads, insufficient/poor validation, expired runs or historical containers. Inspect `time_budget_extended` for fold counts, CV score and deadline; final feasibility still comes only from holdout evaluation. A stalled job is killed at its hard deadline.

Dashboard → Failed shows the latest reason. Adjust limits & retry opens the failed import settings; Start retry creates dedicated recovery work and automatically analyzes a validated download. Analysis failures offer Retry analysis. Unsupported failures link to dataset settings. A stale attempt returns a conflict; refresh. Manual Good overrides preserve accuracy, are audited, and can be undone; a new run replaces the override.

Release Smoke projects and Release verification/Agriculture/Animals categories are intentionally omitted from Dashboard totals and drill-downs. Find their preserved records through Datasets with archived records included.

Research missing: Discuss with AI shows queued/running/failed separately from feasibility. Good runs are discovered on the next Cron tick. Provider/model failures retry three times; then use Retry research. Activity records completion/retry/failure. Inspect `dataset_research` status, attempts, lease and error. Expired claims recover after five minutes; reports are tied to the current Good analysis and hidden on a newer/non-Good run. No paper found means no match in the bounded metadata search, not no published work. Title-only evidence cannot establish dataset use or authors’ future work.

Research generation v2: broaden topic searches separately from exact dataset matches; source identity stays unverified. Only evidence-backed future-work flags appear under reported future work. Unsupported lab/segmentation proposals fall back to controlled image-classification experiments with mandatory label checks. Old reports remain historical; v2 backfills current Good runs. Structured JSON generation and authenticated Markdown brief downloads are validated independently.

Zenodo/UCI empty results: only public image-classification ZIP candidates qualify. Multiple ZIPs, CSV-only features, unsupported metadata or missing download links are skipped; source HTTP failures appear in Activity. Missing sample count means the current snapshot has no saved validated count, not zero samples. App/Hardware ideas are backfilled on reconciliation; check dataset_extension_ideas for the current Good run. Hardware applicability is a conditional concept, not a completed device validation.

### Bounding boxes are not class folders

If profile advice identifies boxes, use Object detection and the local runner rather than the image classifier. Review mixed or undersampled evidence, configure names in annotation-ID order, and use reviewed group IDs plus an independent test split. Keep the original release manifest for comparison. A paused receipt needs its exact local output folder and original pinned inputs before continuing; an interrupted training process without a verified checkpoint is not a completed run. For model registry, small pilot and edge-measurement guidance, see `training/DETECTION.md`.


Completed Studies: use Email staff or a group alias, not the in-app field, for mailing lists. “Accepted by mail service” is not proof of distribution by a list. If nothing arrives, check the group’s posting, moderation and spam settings for feasibility@schovia.work. A notice in an uncertain state is not retried automatically to avoid duplicates; check sender delivery logs before any resend. Open the study while signed into an already authorized account.

### Project search and mail
A study without a recorded TIE or target submission date is omitted when that filter is active. Clear the filters to find it and update its details or conference plan. For a linked private Google Doc, paste a report excerpt under search materials to index terms; the app does not fetch private Google Docs or send excerpts to an external model. A richer email preview becomes stale when inputs change. Reopen the preview to approve the current text, or choose the link-only option. Email service acceptance is not proof of inbox delivery.

### Comparing image-classification scores
Completed analysis runs show the method actually used, including the frozen ResNet-18/ridge screen or full ResNet-152 fine-tune. Open the comparison panel and paste another run's ID to check whether saved holdout images and labels match. A matching fingerprint is not proof of identical training data or independent sites; use an explicit grouped split when a dataset has related images. Missing or invalid manifests are shown as unverified.

### Completed study uploads and dashboard counts
- Open a staff-study report directly from the Dashboard drilldown or through Completed Feasibilities. Existing Drive permissions still apply. In **Edit details**, correct the study title or replace an outdated report link.
- **Good · assigned** and **Good · unassigned** refer to technical feasibility, not publication readiness. The dashboard counts staff uploads and Automator results separately. Withdrawn results do not count as Good.
- **Submit feasibility** needs only the report and dataset links. The app records the signed-in submitter. If the report requires sign-in, use the optional private excerpt for automatic field inference, or save the links and fill missing details later. A supported explicit report line, such as `TIE basis: one public dataset + machine learning`, can populate the rule-based estimate. Unsupported evidence leaves TIE unassessed.
- Email preview is optional, including for detailed notices; if shown, a stale preview must not be sent. Automatic link-only notices are off unless `COMPLETED_STUDY_UPLOAD_NOTIFY_TO` is configured for an approved staff group. Automatic notices never replay old uploads.

### Open a report from the Dashboard
In a Dashboard drilldown, the project name opens its existing source report. Staff reports keep the original Doc or Drive permissions. A completed, eligible Automator analysis opens its PDF in the browser. Rows without an eligible report show why a report is unavailable. Use Manage study or Manage dataset for edits, assignments or run details.

### A publication search misses the dataset's original paper
In a dataset's Publication case, expand **Dataset source citation** and select **Check dataset source**. For public Kaggle datasets this checks the exact source card and a scholarly registry before relying on title or topic keywords. The result distinguishes an explicitly cited DOI or a strongly matching card/abstract from an independently verified equivalent benchmark. The check is read-only; it does not re-run training or publication review.

If the public providers cannot be reached, the exact Potato Disease Leaf Dataset (PLD) can show a previously verified Kaggle v1/Crossref source citation. The result labels that verification date, provider unavailability, and split uncertainty. It is not substituted into other datasets.

### A study has links or addresses in its notes
Save the study normally. If optional detailed email would include a link, address, or possible key, the app preserves the complete study and queues the standard link-only notice instead. The preview and save confirmation say when that happens. Notices never grant access to the study or its attachments. Invalid URLs and stale detailed-email previews still receive a separate message.

Publication review has two distinct outcomes: **Needs publication review** may
mean research executed but comparable evidence was insufficient; **Review
incomplete** means literature retrieval, automated assessment, or worker
processing failed. Verified references retrieved before an assessment error
remain available as partial evidence, not as a publication verdict. The
Technical Good label and measured run are unchanged.

Sign-in is verified by Cloudflare Access; a temporary failure to update the account directory no longer blocks the workspace. The dashboard refreshes on demand and opens additional sourcing or assignment reads only when requested.

A publication decision never edits measured accuracy or run state. If the decision is Failed, use Dataset details to inspect the original technical record rather than assuming an execution error.

### Staff feasibility upload notices

New uploads queue a link-only notice for the configured group and dispatch it in the background for that study only. The project shows acceptance by the mail service, not proof of group delivery. Older queued notices are not replayed automatically by a new upload. When the notice is uncertain, check mail logs before any resend. The Completed Feasibilities library shows the original date added and can filter by recorded author or uploader email.

The Completed Feasibilities Date added range uses the UTC date first recorded for the study, not the date it was edited. Both endpoints are inclusive; either may be blank. More filters contains assignment, classification, deadlines, and novelty filters.

For mentor ideas, a baseline score is not a publication outcome. Weak may mean the specific idea is untested or there is insufficient evidence. Open the project and read Publication case. Failed may mean fetch or analysis failed.

Mentor studies automatically retry eligible infrastructure failures twice (after one minute, then five minutes, picked up by the mentor tick). Run history retains each attempt. Invalid input, blocked sources and configured budget exhaustion are not blindly retried.

## Mentor checks: recoveries and unsupported cases
\nTransient failures have bounded automatic retry. Oversize normalized mentor snapshots retry with a smaller balanced sample, never higher network limits. Missing or unsafe sources, ambiguous labels, unimplemented grouped or multimodal studies, and unverified evidence can still prevent a verdict of Good. An incomplete model comparison is shown as unmeasured rather than failed evidence.

### When a mentor idea needs scope review
Ordinary observational crop studies (including research on existing public images of crop symptoms) are not sensitive just because of the subject. The form distinguishes a real scope concern from a proposal that needs clarification. The mentor can revise the description and resubmit repeatedly, or accept the decision and close. Each edit is reviewed again before any project or compute job is created. Review does not override a genuine safety restriction or imply a dataset format is executable.

Image ZIP imports allow 32 MiB combined uncompressed CSV label manifests. The
importer checks bounded headers and reads recognized manifests incrementally.
Unrelated CSV data does not consume the label budget. Archive size, file count,
compression ratio, image path validation and extraction limits remain separate.

When a public archive is organized by storage shard, look for an authoritative
split-aware image manifest before treating folders as classes. Recognized root
manifests with exact relative paths, canonical labels, split roles and SHA-256
can recover an exploratory study on authored training images. Other splits
remain reserved; report any study narrowing or duplicate exclusions. Do not
describe an internal result as a replication of the author's external benchmark.

### Mentor rounds
The dataset page lists submitted rounds independently of later reruns. Use the
queued, started and ended times, the scheduled comparison, tests not scheduled,
and each run's actual evidence. A later round does not erase earlier results.
CPU timing is a compute proxy, not measured electrical power. The runner supports frozen-feature model comparisons, confidence routing,
compact-model distillation, and a descriptive CPU-latency/accuracy frontier.
A round with an unmeasured requested test is incomplete, and temporary
failures can retry. An unavailable test never silently becomes a different
experiment. Actual electrical measurements require hardware, not a CPU proxy.
