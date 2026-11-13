# Throughput review — 2026-11-13

Production baseline: 8 active Good datasets, 3 analyses running, 9 fetches queued. Recent failures were dominated by transfer/extraction/file-count limits, followed by conflicting labels. Review covered discovery, durable dispatch and claims, automatic handoff, daily rules, validation/training, API authentication, progress UI and recovery controls.

| Finding | Implemented improvement | Verification |
|---|---|---|
| Training occupied all download capacity | Two independent fetch slots; preserve three existing analysis slots and dedicated imports | Concurrent dispatch/recreation, kind isolation, bounded slot counts, old singleton occupancy |
| Old waiting batch repeatedly won reconciliation | Rotate two batches per pass even while waiting; isolate per-batch errors | Waiting/broken batches cannot starve subsequent discovery |
| Provider byte metadata discarded | Retain size, prefer smaller known archives within a source page; audit over-budget skips before attempts | Unknown sizes eligible, overrides honored, no source reservation/attempt for skips, exhaustion |
| Good filter concealed pipeline activity | Workspace summary plus Live pipeline with full counts, fold progress, timestamps and failures | Full DB totals vs 25-row limit, archived chains, Access protection, UI checks |
| 20 GiB transfer setting hid independent 1 GiB limits | Expose source-file/extraction/snapshot controls on ordinary advanced forms | Defaults unchanged; existing validated recovery path/image handles overrides |
| API and epoch inputs accepted values rejected by Python | Align API/UI with the Python 20-epoch ceiling | Rendered control regression |

Keep scientific interpretation intact: Good threshold, full ResNet-152 training, five-fold CV, holdout separation, duplicate-label rejection and safety checks remain unchanged. This release improves throughput and transparency; it does not guarantee a new Good result from any particular download.

Future experiments, not silently enabled: compare a frozen-feature screening method against the current baseline before changing scientific output; assess group-aware splits/near-duplicate detection before research claims; add format-aware provider metadata only where reliable (size does not prove valid labels). New source adapters need their own validation/security tests. Daily usable rules retain their requested one validated download per category below threshold; changing that to one Good outcome would require different compute/attempt limits.
