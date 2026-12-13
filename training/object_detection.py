"""Bounded, auditable YOLO bounding-box feasibility. No classification or mask conversion."""
from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import math
import os
import re
import shutil
import sys
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass
from pathlib import Path, PurePosixPath

MODELS = ("yolov8n", "yolo26n", "yolo26s")
SPLITS = ("train", "val", "test")
MAX_MANIFEST = 8 * 1024**2
MAX_LABEL = 128 * 1024
MAX_IMAGE = 24 * 1024**2
MAX_CHECKPOINT = 512 * 1024**2
MAX_TOTAL = 12 * 1024**3
IMAGE_FORMATS = {".jpg": "JPEG", ".jpeg": "JPEG", ".png": "PNG", ".webp": "WEBP"}
ID = re.compile(r"[0-9]+", re.ASCII)
HEX = re.compile(r"[0-9a-f]{64}", re.ASCII)
CAVEATS = [
    "Scene separation is as reliable as the supplied groups. Exact-byte and exact decoded-pixel checks do not detect all near-duplicates or establish capture-session independence.",
    "Select model, size, checkpoint and operating threshold on validation alone. Do not repeat selection on test.",
    "No Raspberry Pi latency, energy or power was measured; a cloud runtime is not an edge measurement.",
]


@dataclass(frozen=True)
class DetectionConfig:
    model: str = "yolo26n"
    mode: str = "pilot"
    epochs: int = 1
    image_size: int = 320
    seed: int = 42
    max_images_per_split: int = 0


def write_json(path: Path, value):
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("x", encoding="utf-8") as f:
        json.dump(value, f, indent=2, allow_nan=False, ensure_ascii=False)
        f.write("\n")
    tmp.replace(path)


def _unique_json_pairs(pairs):
    result = {}
    for k, v in pairs:
        if k in result:
            raise ValueError(f"Duplicate JSON field: {k}")
        result[k] = v
    return result


def _read_json(path, maximum):
    with path.open("rb") as f:
        raw = f.read(maximum + 1)
    if len(raw) > maximum:
        raise ValueError("JSON exceeds size limit")
    return json.loads(raw.decode("utf-8"), object_pairs_hook=_unique_json_pairs)


def _file(root, key, suffixes, limit):
    if not isinstance(key, str) or len(key) > 500 or "\\" in key or ":" in key or any(ord(c) < 32 for c in key):
        raise ValueError("Invalid relative file path")
    pure = PurePosixPath(key)
    if not key or any(c in {"", ".", ".."} for c in key.split("/")) or pure.suffix.lower() not in suffixes:
        raise ValueError("Invalid relative file path")
    current = root
    for part in pure.parts:
        current /= part
        if current.is_symlink():
            raise ValueError(f"Symlinks are not allowed: {key}")
    if not current.is_file() or current.stat().st_size > limit:
        raise ValueError(f"Missing or oversized dataset file: {key}")
    return current


def _sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def _image_sha(path):
    from PIL import Image, ImageOps
    with Image.open(path) as image:
        if image.format != IMAGE_FORMATS[path.suffix.lower()] or not (
            10 <= image.width <= 8192 and 10 <= image.height <= 8192
            and image.width * image.height <= 24_000_000
        ) or getattr(image, "n_frames", 1) != 1:
            raise ValueError(f"Unsupported image format or dimensions: {path.name}")
        # Verify full decoding, not just the header (JPEG verify alone does not decode).
        image.load()
        rgb = ImageOps.exif_transpose(image).convert("RGB")
        h = hashlib.sha256(f"{rgb.width}x{rgb.height}:".encode())
        h.update(rgb.tobytes())
    return _sha(path), h.hexdigest()


def _label_rows(path, classes):
    if path is None:
        return [], ""
    with path.open("rb") as f:
        b = f.read(MAX_LABEL + 1)
    if len(b) > MAX_LABEL:
        raise ValueError("Label exceeds size limit")
    result = []
    seen = set()
    for i, row in enumerate(b.decode("utf-8-sig").splitlines(), 1):
        if not row.strip():
            continue
        fields = row.split()
        if len(fields) != 5 or not ID.fullmatch(fields[0]):
            raise ValueError(f"{path.name}:{i}: expected class x_center y_center width height (boxes only)")
        cls = int(fields[0])
        try:
            x, y, w, h = map(float, fields[1:])
        except ValueError as exc:
            raise ValueError(f"{path.name}:{i}: invalid coordinates") from exc
        if not 0 <= cls < classes or not all(math.isfinite(v) and 0 <= v <= 1 for v in (x, y, w, h)) or w <= 0 or h <= 0:
            raise ValueError(f"{path.name}:{i}: class or box outside supported range")
        if min(x - w / 2, y - h / 2) < -1e-5 or max(x + w / 2, y + h / 2) > 1 + 1e-5:
            raise ValueError(f"{path.name}:{i}: box exceeds image bounds")
        box = (cls, x, y, w, h)
        if box in seen:
            raise ValueError(f"{path.name}:{i}: duplicate box")
        seen.add(box)
        result.append(box)
    return result, "".join(f"{c} {x:.10g} {y:.10g} {w:.10g} {h:.10g}\n" for c, x, y, w, h in result)


def _summarize(rows, classes):
    result = {}
    for split in SPLITS:
        subset = [r for r in rows if r["split"] == split]
        boxes = Counter(box[0] for r in subset for box in r["boxes"])
        result[split] = {
            "images": len(subset), "groups": len({r["group"] for r in subset}),
            "backgroundImages": sum(not r["boxes"] for r in subset),
            "boxes": sum(boxes.values()),
            "perClass": [{"id": i, "name": n, "boxes": boxes[i]} for i, n in enumerate(classes)],
        }
    return result


def validate_dataset(dataset_dir: Path, manifest_path: Path):
    root = dataset_dir.resolve(strict=True)
    if not root.is_dir():
        raise ValueError("Dataset must be an extracted directory")
    doc = _read_json(manifest_path, MAX_MANIFEST)
    if not isinstance(doc, dict) or set(doc) != {"version", "classes", "images"} or type(doc["version"]) is not int or doc["version"] != 1:
        raise ValueError("Expected a version 1 detection manifest")
    classes, entries = doc["classes"], doc["images"]
    if (not isinstance(classes, list) or not 1 <= len(classes) <= 200 or
        any(not isinstance(n, str) or not n.strip() or len(n) > 100 or any(ord(c) < 32 for c in n) for n in classes) or
        len({n.strip().casefold() for n in classes}) != len(classes)):
        raise ValueError("Class names must be unique, non-empty strings")
    if not isinstance(entries, list) or not 3 <= len(entries) <= 60_000:
        raise ValueError("Expected 3–60000 images")
    groups, digests, pixels, image_names, label_names = {}, {}, {}, set(), set()
    rows = []
    byte_count = 0
    for item in entries:
        if not isinstance(item, dict) or set(item) != {"image", "label", "split", "group"}:
            raise ValueError("Images require image, label (or explicit null for background), split and group")
        image, label, split, group = (item[k] for k in ("image", "label", "split", "group"))
        if split not in SPLITS or not isinstance(group, str) or not group.strip() or len(group) > 200 or any(ord(c) < 32 for c in group):
            raise ValueError("Every image needs a train/val/test split and a scene group")
        group_key = group.strip().casefold()
        if groups.setdefault(group_key, split) != split:
            raise ValueError(f"Scene group overlaps multiple splits: {group}")
        image_path = _file(root, image, IMAGE_FORMATS, MAX_IMAGE)
        label_path = _file(root, label, {".txt"}, MAX_LABEL) if label is not None else None
        if image.casefold() in image_names or label is not None and label.casefold() in label_names:
            raise ValueError("A relative image or label path occurs more than once")
        image_names.add(image.casefold())
        if label is not None:
            label_names.add(label.casefold())
        byte_count += image_path.stat().st_size + (label_path.stat().st_size if label_path else 0)
        if byte_count > MAX_TOTAL:
            raise ValueError("Dataset exceeds aggregate size limit")
        digest, pixel_digest = _image_sha(image_path)
        if digests.setdefault(digest, split) != split:
            raise ValueError("An exact-byte image duplicate occurs across splits")
        if pixels.setdefault(pixel_digest, split) != split:
            raise ValueError("An exact decoded-pixel image duplicate occurs across splits")
        boxes, normalized = _label_rows(label_path, len(classes))
        rows.append({**item, "group": group_key, "source": image_path, "sha256": digest, "boxes": boxes, "normalized": normalized})
    summary = _summarize(rows, classes)
    for split, s in summary.items():
        if not s["images"] or not s["boxes"]:
            raise ValueError(f"{split} must contain annotated images")
    if any(c["boxes"] == 0 for c in summary["train"]["perClass"]):
        raise ValueError("Every named class needs at least one training box")
    return {"classes": classes, "rows": rows, "summary": summary, "exactDuplicatesWithinSplits": len(rows) - len(digests),
            "exactPixelDuplicatesWithinSplits": len(rows) - len(pixels)}


def _sample(data, config):
    """Bound runtime without splitting groups. Preserve all feasible per-split classes first."""
    cap = config.max_images_per_split
    if not cap:
        return data["rows"]
    selected = []
    for split in SPLITS:
        groups = defaultdict(list)
        for r in data["rows"]:
            if r["split"] == split:
                groups[r["group"]].append(r)
        ordered = sorted(groups.items(), key=lambda pair: hashlib.sha256(f"{config.seed}:{pair[0]}".encode()).digest())
        counts, seen = 0, set()
        for priority in (True, False):
            remaining = []
            for group, rows in ordered:
                if counts + len(rows) > cap:
                    continue
                ids = {b[0] for r in rows for b in r["boxes"]}
                if priority and not ids.difference(seen):
                    remaining.append((group, rows))
                    continue
                counts += len(rows)
                selected.extend(rows)
                seen.update(ids)
            ordered = remaining
        if not seen or split == "train" and len(seen) != len(data["classes"]):
            raise ValueError(f"The pilot limit cannot select an annotated, class-covered {split} subset without splitting a group")
    return selected


def _ensure_config(c):
    if (c.model not in (*MODELS, "yolox-nano") or c.mode not in {"preflight", "pilot", "full"}
        or type(c.epochs) is not int or not 1 <= c.epochs <= 100
        or c.mode == "pilot" and c.epochs != 1
        or c.image_size not in (320, 416, 640)
        or type(c.seed) is not int or not 0 <= c.seed < 2**31
        or type(c.max_images_per_split) is not int or not 0 <= c.max_images_per_split <= 20_000):
        raise ValueError("Unsupported detection parameters")
    if c.model == "yolox-nano" and (c.mode == "full" or c.max_images_per_split > 500):
        raise ValueError("YOLOX Nano Scratch is pilot-only and bounded to 500 images per split")
    if c.mode == "pilot" and not 1 <= c.max_images_per_split <= 1000:
        raise ValueError("A one-epoch pilot needs a limit of 1–1000 images per split")


def _fingerprint(rows, classes):
    normalized = (classes, [
        (r["image"], r["sha256"], r["label"], r["boxes"], r["split"], r["group"])
        for r in sorted(rows, key=lambda r: r["image"])
    ])
    return hashlib.sha256(json.dumps(normalized, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def _stage(rows, classes, output, split_scope, fit_root=None):
    for split in split_scope:
        (output / "images" / split).mkdir(parents=True)
        (output / "labels" / split).mkdir(parents=True)
    for i, r in enumerate(q for q in rows if q["split"] in split_scope):
        stem = f"img-{i:06d}"
        p = output / "images" / r["split"] / (stem + r["source"].suffix.lower())
        shutil.copyfile(r["source"], p)
        if _sha(p) != r["sha256"]:
            raise ValueError("Dataset changed after validation")
        (output / "labels" / r["split"] / (stem + ".txt")).write_text(r["normalized"], encoding="utf-8")
    p = output / "data.yaml"
    # JSON is a subset of YAML. Never execute a user-supplied dataset configuration.
    # Omit test paths from the trainer's YAML so checkpoint selection cannot access the test set.
    write_json(p, {"path": str(output), "train": str((fit_root or output) / "images" / "train"),
                   "val": str((fit_root or output) / "images" / "val"),
                   **({"test": "images/test"} if "test" in split_scope else {}),
                   "names": classes})
    return p


def _rate(x):
    if isinstance(x, bool) or not isinstance(x, (float, int)) or not math.isfinite(x) or not 0 <= x <= 1:
        raise ValueError("Trainer returned a non-finite or out-of-range metric")
    return float(x)


def _metrics(m, support):
    if not isinstance(m, dict) or set(m) != {"mAP50", "mAP50_95", "precision", "recall", "perClass"}:
        raise ValueError("Trainer returned incomplete detection metrics")
    per_class = {i["id"]: i for i in m["perClass"]}
    expected = {i["id"] for i in support["perClass"] if i["boxes"]}
    if len(per_class) != len(m["perClass"]) or set(per_class) != expected:
        raise ValueError("Trainer did not report exactly the classes present in the split")
    return {**{k: _rate(m[k]) for k in ("mAP50", "mAP50_95", "precision", "recall")}, "perClass": [
        {**i, **({k: _rate(per_class[i["id"]][k]) for k in ("mAP50", "mAP50_95", "precision", "recall")}
                 if i["id"] in per_class else {"status": "no-ground-truth"})}
        for i in support["perClass"]
    ]}


class SectionPaused(Exception):
    """The trainer saved an epoch checkpoint and stopped at the operator's limit."""

    def __init__(self, completed_epochs, checkpoint_sha256, checkpoint_relative="model/weights/last.pt"):
        self.completed_epochs = completed_epochs
        self.checkpoint_sha256 = checkpoint_sha256
        self.checkpoint_relative = checkpoint_relative


def run_detection(dataset_dir: Path, manifest_path: Path, output_dir: Path, config: DetectionConfig,
                  backend=None, emit=lambda _: None, *, section_seconds: int = 0, resume: bool = False):
    """Inspect, stage, train on train/val, then evaluate selected checkpoint once on test."""
    _ensure_config(config)
    if type(section_seconds) is not int or not 0 <= section_seconds <= 14400 or (section_seconds or resume) and config.mode != "full":
        raise ValueError("Only full runs support bounded manual continuation sections")
    if (section_seconds or resume) and (backend is None or not hasattr(backend, "train_section")):
        raise ValueError("The detection backend does not support checkpointed sections")
    root = dataset_dir.resolve(strict=True)
    out = output_dir.resolve()
    if out.is_relative_to(root) or root.is_relative_to(out):
        raise ValueError("Output must be separate from the dataset")
    emit({"event": "validating-dataset"})
    data = validate_dataset(root, manifest_path)
    rows, classes = _sample(data, config), data["classes"]
    summary = _summarize(rows, classes)
    if not resume:
        out.mkdir(parents=True, mode=0o700, exist_ok=True)
        if any(out.iterdir()):
            raise ValueError("Output directory is not empty")
    elif not out.is_dir() or out.stat().st_mode & 0o022:
        raise ValueError("Resume requires the operator-owned output from the paused run")
    caveats = CAVEATS.copy()
    for split in SPLITS:
        missing = [i["name"] for i in summary[split]["perClass"] if not i["boxes"]]
        if missing:
            caveats.append(f"{split} has no ground truth for {', '.join(missing)}.")
    if config.mode == "pilot":
        caveats.append("One-epoch bounded screening on validation only. The test split was not scored; this is not a full-run performance claim.")
    report = {
        "schemaVersion": 1, "task": "object-detection", "status": "validated",
        "config": asdict(config), "classes": classes, "fullSplitCounts": data["summary"],
        "evaluatedSplitCounts": summary, "datasetDigest": _fingerprint(data["rows"], classes),
        "selectedDigest": _fingerprint(rows, classes),
        "exactDuplicatesWithinSplits": data["exactDuplicatesWithinSplits"],
        "exactPixelDuplicatesWithinSplits": data["exactPixelDuplicatesWithinSplits"], "caveats": caveats,
    }
    state_path = out / "section-state.json"
    previous = None
    if resume:
        previous = _read_json(state_path, 64 * 1024)
        identity = {k: report[k] for k in ("config", "datasetDigest", "selectedDigest")}
        if previous.get("identity") != identity or previous.get("backend") != backend.provenance:
            raise ValueError("Resume dataset, settings or trusted model identity differ from the paused run")
        if not isinstance(previous.get("completedEpochs"), int) or not 0 < previous["completedEpochs"] < config.epochs:
            raise ValueError("Resume state does not identify an unfinished full run")
        if (out / "score-data").exists() or (out / "holdout").exists():
            raise ValueError("Cannot resume a run whose final holdout evaluation started")
        shutil.rmtree(out / "fit-data")
    write_json(out / "preflight.json", report)
    if config.mode != "preflight":
        if backend is None:
            raise ValueError("No licensed, operator-configured detection backend is available")
        # Reserve adequate disk for both separate fit and independently scored holdout data.
        sizes = sum(r["source"].stat().st_size + len(r["normalized"].encode("utf-8"))
                    for r in rows if r["split"] != "test" or config.mode == "full")
        if sizes + 384 * 1024**2 > shutil.disk_usage(out).free:
            raise ValueError("Detection training and scoring need more staging disk; use a bounded pilot or a larger trainer")
        # Stage holdout after selecting a checkpoint, never before.
        train_yaml = _stage(rows, classes, out / "fit-data", ("train", "val"))
        emit({"event": "training", "model": config.model, "epochs": config.epochs})
        try:
            checkpoint = (backend.train_section(train_yaml, out / "fit", config, section_seconds, previous, emit)
                          if section_seconds or resume else backend.train(train_yaml, out / "fit", config))
        except SectionPaused as paused:
            if (not 0 < paused.completed_epochs < config.epochs or
                previous and previous["completedEpochs"] >= paused.completed_epochs or
                not HEX.fullmatch(paused.checkpoint_sha256)):
                raise ValueError("Trainer did not produce a valid advancing checkpoint")
            write_json(state_path, {
                "identity": {k: report[k] for k in ("config", "datasetDigest", "selectedDigest")},
                "backend": backend.provenance, "completedEpochs": paused.completed_epochs,
                "checkpointSha256": paused.checkpoint_sha256, "checkpointRelative": paused.checkpoint_relative,
            })
            report.update(status="paused", section={"completedEpochs": paused.completed_epochs,
                          "targetEpochs": config.epochs, "requestedSeconds": section_seconds})
            report["caveats"].append("Paused only after validation and checkpoint save at a completed epoch. A long epoch can exceed the target. Continue manually; do not treat resumed runs as bitwise identical.")
            write_json(out / "results.json", report)
            emit({"event": "paused", **report["section"]})
            return report
        emit({"event": "evaluating", "split": "val"})
        val = _metrics(backend.evaluate(checkpoint, train_yaml, "val", out / "validation", config), summary["val"])
        test = None
        if config.mode == "full":
            test_yaml = _stage(rows, classes, out / "score-data", ("test",), out / "fit-data")
            emit({"event": "evaluating", "split": "test"})
            test = _metrics(backend.evaluate(checkpoint, test_yaml, "test", out / "holdout", config), summary["test"])
        report.update(status="completed", validation=val, holdout=test, backend=backend.provenance)
        report["caveats"].append(backend.provenance.get("precisionRecallDefinition") or
                                 "Reported precision/recall use each evaluator split’s best-F1 point; those are descriptive metrics, not a fixed deployment operating point.")
    write_json(out / "results.json", report)
    if state_path.exists():
        state_path.unlink()
    emit({"event": "completed", "status": report["status"]})
    return report


class UltralyticsBackend:
    """Opt-in plugin. Only local operator-approved, version-pinned, SHA-pinned weights."""

    def __init__(self, registry_path: Path, model: str):
        if model not in MODELS:
            raise ValueError("Model is not allowlisted")
        self.registry = _read_json(registry_path, 128 * 1024)
        license = self.registry.get("license")
        if license not in ("ultralytics-enterprise", "agpl-compliant"):
            raise ValueError("Ultralytics requires an explicit operator-approved license mode")
        version = self.registry.get("ultralyticsVersion")
        if not isinstance(version, str) or importlib.metadata.version("ultralytics") != version:
            raise ValueError("Installed Ultralytics package does not match the operator pin")
        entry = self.registry.get("models", {}).get(model, {})
        sha = entry.get("sha256")
        if not isinstance(sha, str) or not HEX.fullmatch(sha):
            raise ValueError("Model is missing a pinned SHA-256")
        if not isinstance(entry.get("path"), str):
            raise ValueError("Model path is not configured")
        path = Path(entry["path"])
        if not path.is_absolute() or path.suffix != ".pt" or not path.is_file() or path.stat().st_size > MAX_CHECKPOINT:
            raise ValueError("Model must be a bounded local .pt file")
        self.model, self.path = model, path
        self.provenance = {"name": "ultralytics", "version": version, "weightsSha256": sha,
                           "licenseMode": license, "device": "cpu", "optimizer": "AdamW", "learningRate": 0.001}
        self.yolo = None

    def train(self, data, output, config):
        return self.train_section(data, output, config, 0, None, lambda _: None)

    def train_section(self, data, output, config, section_seconds, previous, emit):
        import time
        deadline = time.monotonic() + section_seconds if section_seconds else float("inf")
        output.mkdir(exist_ok=bool(previous))
        os.environ["YOLO_CONFIG_DIR"] = str(output / "settings")
        os.environ["YOLO_OFFLINE"] = "true"
        os.environ["YOLO_AUTOINSTALL"] = "false"
        os.environ["WANDB_MODE"] = "disabled"
        os.environ["COMET_MODE"] = "DISABLED"
        os.environ["HF_HUB_OFFLINE"] = "1"
        os.environ["OMP_NUM_THREADS"] = "2"
        os.environ["MKL_NUM_THREADS"] = "2"
        # Dependency is intentionally not installed in the proprietary default image.
        from ultralytics import YOLO, settings
        from ultralytics.data import utils as dataset_utils
        import torch
        # check_det_dataset can try to fetch a font even with plots disabled.
        # This non-plotting CLI does not need a font and may run without egress.
        dataset_utils.check_font = lambda *_args, **_kwargs: None
        torch.set_num_threads(2)
        settings.update({k: False for k in ("sync", "hub", "wandb", "comet", "mlflow", "neptune", "raytune", "clearml", "dvc", "tensorboard") if k in settings})
        self.yolo = YOLO
        local = output / (self.model + ".pt")
        if previous is None:
            with self.path.open("rb") as src, local.open("xb") as dst:
                while chunk := src.read(1024**2):
                    if dst.tell() + len(chunk) > MAX_CHECKPOINT:
                        raise ValueError("Checkpoint exceeds size limit")
                    dst.write(chunk)
            if _sha(local) != self.provenance["weightsSha256"]:
                raise ValueError("Checkpoint digest does not match the operator pin")
        else:
            local = _file(output, previous.get("checkpointRelative"), {".pt"}, MAX_CHECKPOINT)
            if local.name != "last.pt" or _sha(local) != previous["checkpointSha256"]:
                raise ValueError("Paused checkpoint is missing or has changed")
        net = YOLO(str(local), task="detect", verbose=False)
        if previous and (not net.ckpt or net.ckpt.get("epoch") != previous["completedEpochs"] - 1
                         or not net.ckpt.get("optimizer")):
            raise ValueError("Paused checkpoint lacks matching training progress or optimizer state")

        emitted = previous["completedEpochs"] if previous else 0

        def after_epoch(trainer):
            nonlocal emitted
            done = trainer.epoch + 1
            # Recent Ultralytics calls this callback again during final evaluation.
            if not emitted < done <= config.epochs:
                return
            emitted = done
            emit({"event": "epoch-finished", "completedEpochs": done, "targetEpochs": config.epochs})
            if done < config.epochs and time.monotonic() >= deadline:
                last = Path(trainer.last)
                if not last.is_file() or not last.resolve().is_relative_to(output):
                    raise ValueError("Trainer did not save a local resume checkpoint")
                raise SectionPaused(done, _sha(last), last.resolve().relative_to(output).as_posix())

        net.add_callback("on_fit_epoch_end", after_epoch)
        if previous:
            net.train(resume=True, data=str(data), save_dir=str(local.parent.parent),
                      device="cpu", workers=0, amp=False, plots=False)
        else:
            net.train(data=str(data), epochs=config.epochs, imgsz=config.image_size, optimizer="AdamW",
                      lr0=0.001, seed=config.seed, deterministic=True, device="cpu", workers=0,
                      batch=4, amp=False, cache=False, plots=False, save=True, val=True, patience=0,
                      project=str(output), name="model", exist_ok=True)
        best = Path(net.trainer.best)
        if not best.is_file() or not best.resolve().is_relative_to(output):
            raise ValueError("Training did not produce a local selected checkpoint")
        self.provenance["selectedCheckpointSha256"] = _sha(best)
        return best

    def evaluate(self, checkpoint, data, split, output, config):
        if not self.yolo or not checkpoint.is_file() or _sha(checkpoint) != self.provenance["selectedCheckpointSha256"]:
            raise ValueError("Selected checkpoint unavailable or altered")
        model = self.yolo(str(checkpoint), task="detect", verbose=False)
        box = model.val(data=str(data), split=split, imgsz=config.image_size, device="cpu",
                        workers=0, batch=4, plots=False, project=str(output.parent), name=output.name,
                        exist_ok=True).box
        return {
            "mAP50": float(box.map50), "mAP50_95": float(box.map), "precision": float(box.mp), "recall": float(box.mr),
            "perClass": [{"id": int(cls), "precision": float(box.p[i]), "recall": float(box.r[i]),
                          "mAP50": float(box.ap50[i]), "mAP50_95": float(box.ap[i])}
                         for i, cls in enumerate(box.ap_class_index)],
        }


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--dataset-dir", required=True, type=Path)
    p.add_argument("--manifest", required=True, type=Path)
    p.add_argument("--output-dir", required=True, type=Path)
    p.add_argument("--model", choices=MODELS, default="yolo26n")
    p.add_argument("--mode", choices=("preflight", "pilot", "full"), default="preflight")
    p.add_argument("--epochs", type=int, default=1)
    p.add_argument("--image-size", type=int, default=320)
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--max-images-per-split", type=int)
    p.add_argument("--model-registry", type=Path, help="Operator-owned registry, never a dataset attachment")
    p.add_argument("--section-seconds", type=int, default=0, help="Full runs only; pause after the next completed epoch past this budget")
    p.add_argument("--resume", action="store_true", help="Manually continue a paused, operator-owned output directory")
    a = p.parse_args(argv)
    try:
        cap = a.max_images_per_split if a.max_images_per_split is not None else (200 if a.mode == "pilot" else 0)
        config = DetectionConfig(a.model, a.mode, a.epochs, a.image_size, a.seed, cap)
        backend = UltralyticsBackend(a.model_registry, a.model) if a.mode != "preflight" and a.model_registry else None
        run_detection(a.dataset_dir, a.manifest, a.output_dir, config, backend,
                      lambda e: print(json.dumps(e), flush=True), section_seconds=a.section_seconds, resume=a.resume)
    except (OSError, ValueError, RuntimeError, ImportError) as exc:
        print(f"Object detection failed: {exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
