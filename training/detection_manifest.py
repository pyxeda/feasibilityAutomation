"""Build a reviewed YOLO box manifest without executing dataset configuration."""
import argparse
import csv
import json
import random
import re
from collections import Counter, defaultdict
from pathlib import Path

IMAGE = {".jpeg", ".jpg", ".png", ".webp"}
ALIASES = {"train": "train", "val": "val", "valid": "val", "validation": "val", "test": "test"}
RF = re.compile(r"[_.-]rf[_.-][a-z0-9]{8,}$", re.I)
SOURCE = re.compile(r"[-_.](?:jpg|jpeg|png|webp|bmp)$", re.I)


def find_pairs(root):
    entries = []
    seen = set()
    for path in sorted(root.rglob("*")):
        if path.is_symlink():
            raise ValueError("Remove symbolic links from the dataset directory.")
        if not path.is_file() or path.suffix.lower() not in IMAGE:
            continue
        rel = path.relative_to(root)
        parts = rel.parts
        candidates = [(i, ALIASES[x.lower()]) for i, x in enumerate(parts[:-1]) if x.lower() in ALIASES]
        if len(candidates) != 1:
            continue
        i, split = candidates[0]
        indexes = [j for j, x in enumerate(parts[:-1]) if x.lower() == "images"]
        if len(indexes) != 1 or abs(i - indexes[0]) != 1:
            continue
        j = indexes[0]
        label = Path(*parts[:j], "labels", *parts[j + 1:]).with_suffix(".txt")
        if label in seen:
            raise ValueError(f"Multiple images use the same label path: {label}")
        seen.add(label)
        label_path = root / label
        if not label_path.is_file():
            raise ValueError(f"Missing {label}; use an explicit empty .txt for a verified background image.")
        stem = path.stem
        base = RF.sub("", stem)
        if base != stem:
            base = SOURCE.sub("", base)
        group = "name:" + base.casefold()
        entries.append({"image": rel.as_posix(), "label": label.as_posix(), "split": split, "group": group})
        if len(entries) > 50_000:
            raise ValueError("More than 50,000 image pairs; curate a bounded dataset first.")
    if {item["split"] for item in entries} != {"train", "val", "test"}:
        raise ValueError("Expected distinct train, val/valid, and test images/labels folders. Do not substitute validation for test.")
    return entries


def review_groups(entries, path):
    mapping = {}
    if path.stat().st_size > 16 * 1024**2:
        raise ValueError("Group CSV exceeds 16 MiB.")
    with path.open(encoding="utf-8-sig", newline="") as fd:
        reader = csv.DictReader(fd)
        if set(reader.fieldnames or ()) != {"image", "group"}:
            raise ValueError("Group CSV requires exactly image,group headers.")
        for row in reader:
            image, group = row["image"], row["group"]
            if not image or image in mapping or not group or len(group) > 120 or group.strip() != group or any(ord(c) < 32 for c in group):
                raise ValueError("Duplicate image path, blank group, or invalid group name in CSV.")
            mapping[image] = group
    if set(mapping) != {item["image"] for item in entries}:
        raise ValueError("Reviewed CSV must include exactly one group for every discovered image.")
    # A reviewer may merge inferred variant groups but may not split known variants.
    inferred = defaultdict(set)
    for item in entries:
        inferred[item["group"]].add(mapping[item["image"]].casefold())
    if any(len(groups) > 1 for groups in inferred.values()):
        raise ValueError("A reviewed group map may not separate names identified as variants.")
    for item in entries:
        item["group"] = mapping[item["image"]]


def clean_split(entries):
    splits = defaultdict(set)
    for item in entries:
        splits[item["group"].casefold()].add(item["split"])
    priority = {"train": 0, "val": 1, "test": 2}
    chosen = {k: max(v, key=priority.get) for k, v in splits.items()}
    dropped = Counter()
    clean = []
    for item in entries:
        if chosen[item["group"].casefold()] == item["split"]:
            clean.append(item)
        else:
            dropped[item["split"]] += 1
    return clean, dropped


def pilot_subset(entries, seed, max_train):
    """Select intact training groups, retaining source order and leaving val/test untouched."""
    if not max_train:
        return entries
    groups = defaultdict(list)
    for item in entries:
        if item["split"] == "train":
            groups[item["group"].casefold()].append(item)
    order = sorted(groups)
    random.Random(seed).shuffle(order)
    keep = set()
    count = 0
    for group in order:
        size = len(groups[group])
        if count + size <= max_train:
            keep.add(group)
            count += size
    if not keep:
        raise ValueError("No whole training group fits the pilot limit.")
    return [x for x in entries if x["split"] != "train" or x["group"].casefold() in keep]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset-dir", required=True, type=Path)
    parser.add_argument("--classes", required=True, type=Path, help="JSON class-name array in annotation ID order")
    parser.add_argument("--output", required=True, type=Path, help="New manifest JSON path")
    parser.add_argument("--reviewed-groups", type=Path, help="Complete image,group CSV with reviewed scene assignments")
    parser.add_argument("--group-template", type=Path, help="Write CSV with inferred groups as a review starting point")
    parser.add_argument("--remove-overlap", action="store_true", help="Drop matching earlier-split images; keep fixed test and prefer test, then val, then train")
    parser.add_argument("--pilot-train-cap", type=int, default=0, help="Optionally cap train only in whole groups; verify per-class support afterwards")
    parser.add_argument("--seed", type=int, default=42)
    a = parser.parse_args(argv)
    try:
        if not a.dataset_dir.is_dir():
            raise ValueError("Choose an extracted dataset directory.")
        if not 0 <= a.pilot_train_cap <= 2000:
            raise ValueError("Pilot training cap must be between 0 and 2,000.")
        if a.classes.stat().st_size > 32_768:
            raise ValueError("Class-name JSON exceeds 32 KiB.")
        classes = json.loads(a.classes.read_text(encoding="utf-8-sig"))
        if not isinstance(classes, list) or not 1 <= len(classes) <= 100 or any(not isinstance(x, str) or not x.strip() or len(x) > 100 for x in classes) or len(set(classes)) != len(classes):
            raise ValueError("Supply 1–100 distinct, nonempty class names in label-ID order.")
        images = find_pairs(a.dataset_dir)
        if a.group_template:
            with a.group_template.open("x", encoding="utf-8", newline="") as fd:
                out = csv.DictWriter(fd, ["image", "group"], quoting=csv.QUOTE_ALL)
                out.writeheader()
                out.writerows({k: row[k] for k in ("image", "group")} for row in images)
        if a.reviewed_groups:
            review_groups(images, a.reviewed_groups)
        clean, dropped = clean_split(images)
        if dropped and not a.remove_overlap:
            print(json.dumps({"wouldDrop": dict(dropped), "note": "Cross-split groups found; review assignments and rerun with --remove-overlap to drop earlier-split members."}))
            return 2
        images = pilot_subset(clean, a.seed, a.pilot_train_cap)
        if {row["split"] for row in images} != {"train", "val", "test"}:
            raise ValueError("No images remain in at least one split; review the groups.")
        manifest = {"version": 1, "classes": classes, "images": images}
        with a.output.open("x", encoding="utf-8") as fd:
            json.dump(manifest, fd, indent=2, ensure_ascii=False)
            fd.write("\n")
        print(json.dumps({"images": dict(Counter(x["split"] for x in images)), "earlierSplitImagesRemoved": dict(dropped),
            "grouping": "reviewed CSV" if a.reviewed_groups else "filename heuristics only; review near-duplicates before claiming scene independence",
            "warning": "Class coverage and annotation geometry are checked by detector preflight. Validation and test remain distinct."}))
        return 0
    except (OSError, ValueError, csv.Error) as exc:
        parser.exit(2, f"Manifest not built: {exc}\n")


if __name__ == "__main__":
    raise SystemExit(main())
