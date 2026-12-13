"""Subprocess for hosted detection. Does not receive HTTP credentials or signing secrets."""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import struct
import sys
import zipfile
from pathlib import Path, PurePosixPath

from training.detection_manifest import clean_split, find_pairs, review_groups
from training.hosted_detection import clipping, read_json
from training.object_detection import (
    DetectionConfig, IMAGE_FORMATS, MAX_IMAGE, MAX_LABEL, MAX_MANIFEST, MAX_TOTAL, UltralyticsBackend, run_detection,
)

MAX_ENTRIES = 60_000
MAX_HOSTED_EXTRACTED = 4 * 1024**3
EXTRACTION_DISK_RESERVE = 384 * 1024**2
MAX_YAML = 65536
YAML = {"data.yaml", "data.yml", "dataset.yaml", "dataset.yml"}
CONTROL = re.compile(r"[\x00-\x1f\x7f]")


def emit(event):
    print(json.dumps(event, allow_nan=False), flush=True)


def _directory_bound(archive):
    """Cap central-directory memory before stdlib creates potentially millions of ZipInfo objects."""
    with archive.open("rb") as f:
        length = f.seek(0, 2)
        start = max(0, length - 65557)
        f.seek(start)
        tail = f.read()
    # More than one marker can occur in the comment, so find the one with an exact comment length.
    for pos in range(len(tail) - 22, -1, -1):
        if tail[pos:pos + 4] != b"PK\x05\x06":
            continue
        disk, cdisk, disk_count, nfiles, size, offset, comment = struct.unpack_from("<4H2IH", tail, pos + 4)
        if pos + 22 + comment != len(tail):
            continue
        if (disk or cdisk or disk_count != nfiles or not 1 <= nfiles <= MAX_ENTRIES
            or offset + size != start + pos or size > 32 * 1024**2):
            raise ValueError("Dataset ZIP directory is too large or uses an unsupported multi-part/ZIP64 format")
        return nfiles
    raise ValueError("Invalid dataset ZIP directory")


def _extract(archive, dest, wanted=None):
    nfiles = _directory_bound(archive)
    dest.mkdir(mode=0o700)
    total = 0
    extraction_budget = min(MAX_TOTAL, MAX_HOSTED_EXTRACTED,
                            max(0, shutil.disk_usage(dest).free - EXTRACTION_DISK_RESERVE))
    paths = set()
    extracted = set()
    with zipfile.ZipFile(archive) as z:
        members = z.infolist()
        if len(members) != nfiles:
            raise ValueError("Dataset ZIP directory count does not match")
        for item in members:
            path = item.orig_filename
            raw = path[:-1] if path.endswith("/") else path
            mode = (item.external_attr >> 16) & 0o170000
            if (not raw or len(raw) > 500 or "\\" in raw or ":" in raw or CONTROL.search(raw)
                or any(x in {"", ".", ".."} for x in raw.split("/"))
                or mode not in (0, 0o100000, 0o040000) or item.flag_bits & 1):
                raise ValueError("Dataset ZIP contains an unsafe, encrypted or unsupported entry")
            if raw.casefold() in paths:
                raise ValueError("Dataset ZIP contains duplicate or case-colliding filenames")
            paths.add(raw.casefold())
            if item.is_dir() or raw.startswith("__MACOSX/"):
                continue
            if wanted is not None and raw not in wanted:
                continue
            p = PurePosixPath(raw)
            ext = p.suffix.lower()
            lim = MAX_IMAGE if ext in IMAGE_FORMATS else MAX_LABEL if ext == ".txt" else MAX_YAML if p.name.lower() in YAML and wanted is None else 0
            if not lim:
                continue
            if item.file_size > lim:
                raise ValueError("An extracted dataset file exceeds its permitted size")
            if total + item.file_size > extraction_budget:
                raise ValueError("Extracted dataset exceeds the hosted limit or available staging disk")
            total += item.file_size
            q = dest / p
            q.parent.mkdir(parents=True, exist_ok=True)
            with z.open(item) as src, q.open("xb") as out:
                remaining = item.file_size
                while remaining:
                    b = src.read(min(1024**2, remaining))
                    if not b:
                        raise ValueError("Truncated ZIP member")
                    out.write(b)
                    remaining -= len(b)
                if src.read(1):
                    raise ValueError("ZIP member exceeds declared size")
            extracted.add(raw)
    if wanted is not None and wanted - extracted:
        raise ValueError("Reviewed manifest references a missing or unsupported image or label in the ZIP")


def manifest_paths(doc):
    if not isinstance(doc, dict) or not isinstance(doc.get("images"), list) or len(doc["images"]) > MAX_ENTRIES:
        raise ValueError("Invalid reviewed manifest")
    paths = set()
    for row in doc["images"]:
        if not isinstance(row, dict) or set(row) != {"image", "label", "split", "group"}:
            raise ValueError("Invalid reviewed manifest row")
        if not isinstance(row["image"], str) or row["label"] is not None and not isinstance(row["label"], str):
            raise ValueError("Invalid reviewed manifest paths")
        paths.add(row["image"])
        if row["label"] is not None:
            paths.add(row["label"])
    return paths


def classes_from_yaml(dataset):
    candidates = [p for p in dataset.rglob("*") if p.is_file() and p.name.lower() in YAML]
    if len(candidates) != 1:
        raise ValueError("Supply class names in ID order, or one data.yaml with a names field")
    import yaml
    from yaml.tokens import AliasToken, AnchorToken, TagToken
    raw = candidates[0].read_text(encoding="utf-8-sig")
    # No aliases, anchors, custom tags, or configured download action.
    if any(isinstance(t, (AliasToken, AnchorToken, TagToken)) for t in yaml.scan(raw)):
        raise ValueError("Dataset YAML aliases, anchors and custom tags are not supported; supply explicit class names")
    doc = yaml.safe_load(raw)
    if not isinstance(doc, dict) or "download" in doc:
        raise ValueError("Dataset YAML download directives are not supported; supply explicit class names")
    names = doc.get("names")
    if isinstance(names, dict):
        if len(names) > 200 or set(names) != set(range(len(names))) or any(type(i) is not int for i in names):
            raise ValueError("Dataset class IDs must be contiguous integers from zero")
        names = [names[i] for i in range(len(names))]
    if not isinstance(names, list) or not 1 <= len(names) <= 200:
        raise ValueError("Missing or invalid names in dataset YAML")
    if "nc" in doc and (type(doc["nc"]) is not int or doc["nc"] != len(names)):
        raise ValueError("Dataset YAML class count does not match names")
    return names


def main():
    p = argparse.ArgumentParser()
    p.add_argument("work", type=Path)
    p.add_argument("--resume", action="store_true")
    args = p.parse_args()
    work = args.work.resolve(strict=True)
    failure_code = "dataset_invalid"
    try:
        emit({"event": "extracting-dataset"})
        c = read_json(work / "run-config.json", 65536)
        dataset, manifest, groups = work / "dataset", work / "manifest.json", work / "groups.csv"
        explicit = manifest.is_file()
        doc = read_json(manifest, MAX_MANIFEST) if explicit else None
        _extract(work / "dataset.zip", dataset, manifest_paths(doc) if explicit else None)
        # The Worker retains the immutable R2 source. Reclaim the local ZIP before training.
        (work / "dataset.zip").unlink()
        if explicit:
            if c["classes"] is not None and c["classes"] != doc.get("classes"):
                raise ValueError("The selected class order does not match the reviewed manifest")
        else:
            emit({"event": "building-manifest"})
            classes = c["classes"] if c["classes"] is not None else classes_from_yaml(dataset)
            rows = find_pairs(dataset)
            if groups.is_file():
                review_groups(rows, groups)
            # Runner checks folded groups. Use the same identity during overlap removal.
            for row in rows:
                row["group"] = row["group"].strip().casefold()
            keep, dropped = clean_split(rows)
            if dropped and not c["removeOverlap"]:
                raise ValueError("Cross-split groups were found. Review the split or explicitly remove earlier-split matches, preserving test.")
            manifest.write_text(json.dumps({"version": 1, "classes": classes, "images": keep if dropped else rows},
                                          separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
        cfg = DetectionConfig(c["model"], c["mode"], c["epochs"], c["imageSize"], c["seed"], c["maxImagesPerSplit"])
        backend = None
        if c["mode"] != "preflight":
            failure_code = "trainer_error"
            if c["model"] == "yolox-nano":
                from training.hosted_yolox import YoloXScratchBackend
                backend = YoloXScratchBackend(os.environ.get("YOLOX_SOURCE_COMMIT"))
            else:
                backend = UltralyticsBackend(Path(os.environ["YOLO_MODEL_REGISTRY"]), c["model"])
            failure_code = "dataset_invalid"
        def progress(event):
            nonlocal failure_code
            if event.get("event") in {"training", "evaluating"}:
                failure_code = "trainer_error"
            emit(event)
        report = run_detection(dataset, manifest, work / "output", cfg, backend, progress,
                               section_seconds=c["sectionSeconds"], resume=args.resume)
        if not explicit:
            report["manifestPreparation"] = {"groupSource": "reviewed CSV" if groups.is_file() else "filename heuristic",
                                             "removedEarlierSplitImages": dict(dropped)}
            if not groups.is_file():
                report["caveats"].append("Filename groups are screening only. Review repeated scenes and assign verified groups for full evaluation.")
            tmp = work / "output" / "results.json.tmp"
            tmp.write_text(json.dumps(report, indent=2, ensure_ascii=False, allow_nan=False), encoding="utf-8")
            tmp.replace(work / "output" / "results.json")
    except Exception as err:
        # Return a bounded message, not a traceback, file listing or HTTP credential.
        s = clipping(err).replace(str(work), "<run>")
        (work / "failure.json").write_text(json.dumps({"code": failure_code, "error": s}, ensure_ascii=False), encoding="utf-8")
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
