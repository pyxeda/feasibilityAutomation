# Object detection feasibility kit

Use this kit to evaluate models which locate objects with rectangular boxes. It does not run on the Feasibility Automator's existing cloud classification workers. The ZIP has source and documentation, not your images, labels, private credentials, third-party model weights or API keys.

## 1. Prepare the data

- Use a local extracted **YOLO box dataset** with a separate train, validation, and test set. Supported layouts are `train/images/…` + `train/labels/…`, likewise `valid` or `val` and `test`; or `images/train/…` + `labels/train/…`, likewise val and test.
- Each YOLO label line is `class_id center_x center_y width height`, with normalized coordinates. A deliberately empty label file denotes a verified background image. Don’t turn missing annotations into backgrounds. For COCO, export original rectangles to YOLO, preserving split identity. Don’t give this trainer masks, landmarks, rotated boxes, or full-image class labels.
- Make `classes.json` from the published class map in numeric ID order (zero first); the example file in the kit is a format example only.
- In an empty local working folder, unzip the kit. Extract the dataset with a trusted archive tool into a different folder, for example `./dataset`. Verify publisher checksum and terms if available. Don’t run scripts shipped by the dataset.

From the kit folder (Python 3.11+):

```sh
python -m training.detection_manifest --dataset-dir ./dataset --classes ./classes.json --output ./manifest.json --group-template ./groups-to-review.csv
```

Compare groups with the publisher’s capture IDs, source names, and repeated scenes. The helper groups filename-identical stems and common Roboflow suffixes; no automated naming rule proves independence. Use the CSV as a starting point, not as proof. Save reviewed groups as `groups-reviewed.csv`. If you find known cross-split scenes, freeze the test set, drop matching items from the earlier split, and record what changed. This changes training evidence: keep the original manifest and dataset separately.

```sh
python -m training.detection_manifest --dataset-dir ./dataset --classes ./classes.json --output ./reviewed-manifest.json --reviewed-groups ./groups-reviewed.csv --remove-overlap
```

The dataset manifest uses relative image and label paths and explicit split/group IDs. The detector preflight checks readable paths, annotation shape, per-class coverage, exact image hashes and group overlap. It cannot certify that different group IDs depict different scenes. Store the reviewed manifest and any adjudication separately from original labels. A fixed scene-disjoint test matters; the PlasticVision-BD example included related scenes across the released splits.

## 2. Preflight, then train

For preflight, install Pillow in a fresh Python environment (you don’t need Ultralytics for this step). For training, use a designated machine and the operator-approved corresponding package and local checkpoint. [Ultralytics licensing](https://www.ultralytics.com/license) distinguishes AGPL-compliant use from Enterprise terms. The kit requires the operator to record the applicable authorization, exact installed Ultralytics version, and checkpoint SHA-256; it does not verify license entitlement. Never load a checkpoint obtained from an unknown source. Configure package/checkpoint management outside the app. Use a local workstation with outbound access disabled during an offline run; the dataset and model are not sent by Feasibility Automator.

Run the preflight command at the end of this file, using the reviewed manifest when available. Inspect counts, group overlap, missing classes and manifest digest. Move forward only after fixing blockers. If a dataset is very large, use a bounded pilot before committing to a full evaluation. The quick pilot is one epoch and validates on a bounded subset; it doesn't score test. Keep the same manifest and seed if comparing model variants. Use new output folders for different runs. Full runs in this kit request sections of about an hour. A section may overrun the target if its current epoch is still saving; a running epoch is not forcibly interrupted. Resume only after a paused receipt with the same data, settings, checkpoint and output directory. Resume is not promised to be numerically identical to an uninterrupted run.

A low pilot score can indicate short training, an unsuitable resolution, rare classes, or label issues. A high score does not establish generalization. For full runs, choose thresholds or export settings from train/validation, never test. Compare validation and held-out mAP50–95, mAP50, class support, and per-class recall. Metrics are fractions from 0 to 1; one AP point is 0.01.

## 3. Report the evidence

Open `results.json` back in **Object detection → Open a run receipt**. The browser does not upload the result. Save the plan, original and reviewed manifests, configs, receipt and checkpoint in your project storage. Treat the independent test as frozen; don’t use a test score to decide what to try next. Validation and test may not be interchangeable even when their sample counts look similar.

For edge measurements, start with the fastest defensible trained checkpoint. Use `edge-measurements.csv` for on-device batch-one repeated measurements on identical samples. Record board, runtime, precision, resolution, measurement boundary, idle power, number of images, p50 and p95 end-to-end latency, mean watts, joules/image, and run duration. Include preprocessing and postprocessing if reporting end-to-end latency. A CPU runtime, checkpoint size or FLOP estimate is not a power or latency measurement on a Raspberry Pi or ESP32. Don’t claim device measurements unless performed.

## Troubleshooting

- **Class has no ground truth in a split:** inspect class counts; curate more sourced scenes. Never move test samples into training to fix this.
- **Cross-split duplicate or group:** correct the manifest and retain an audit of excluded data. Near-duplicates need separate review.
- **Package version or checksum mismatch:** ask your environment operator for matching approved artifacts. Don’t bypass the check.
- **Can’t read an image:** replace the broken source file from its publisher or exclude it with a documented manifest revision. Don’t silently skip it.
- **Need multi-day training or a target-device benchmark:** use separately approved compute and hardware. A stopped or pilot run is not a full result.
