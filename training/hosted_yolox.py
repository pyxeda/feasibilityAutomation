"""Optional Apache-2.0 YOLOX-Nano scratch-init pipeline smoke. Not Ultralytics or a pretrained benchmark."""
from __future__ import annotations

import contextlib
import io
import json
import math
from pathlib import Path

from training.object_detection import _sha

# Validate the exact official upstream source during image construction; no provider fetch at runtime.
YOLOX_RELEASE = "0.3.0"
YOLOX_COMMIT = "419778480ab6ec0590e5d3831b3afb3b46ab2aa3"
FIXED_SCORE = 0.01
MAX_BOXES = 500


def _imports():
    import numpy as np
    import torch
    from PIL import Image, ImageOps
    from pycocotools.coco import COCO
    from pycocotools.cocoeval import COCOeval
    from yolox.models import YOLOX, YOLOXHead, YOLOPAFPN
    from yolox.utils import postprocess
    return np, torch, Image, ImageOps, COCO, COCOeval, YOLOX, YOLOXHead, YOLOPAFPN, postprocess


def _model(classes, imports):
    _, _, _, _, _, _, YOLOX, YOLOXHead, YOLOPAFPN, _ = imports
    features = [256, 512, 1024]
    backbone = YOLOPAFPN(0.33, 0.25, in_channels=features, depthwise=True)
    head = YOLOXHead(classes, 0.25, in_channels=features, depthwise=True)
    net = YOLOX(backbone, head)
    for component in net.modules():
        if component.__class__.__name__ == "BatchNorm2d":
            component.eps = 1e-3
            component.momentum = 0.03
    head.initialize_biases(1e-2)
    return net.cpu()


def _items(data, split):
    schema = json.loads(data.read_text(encoding="utf-8"))
    path = Path(schema[split])
    if not path.is_absolute():
        path = Path(schema["path"]) / path
    # The runner produces a controlled local layout rather than passing customer YAML to the model.
    return schema["names"], sorted(path.iterdir())


def _read(path, size, imports):
    np, _, Image, ImageOps, *_ = imports
    directory = path.parent.parent.parent
    lab = directory / "labels" / path.parent.name / path.with_suffix(".txt").name
    with Image.open(path) as src:
        im = ImageOps.exif_transpose(src).convert("RGB")
    w, h = im.size
    scale = min(size / w, size / h)
    nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
    im = im.resize((nw, nh), Image.Resampling.BILINEAR)
    canvas = Image.new("RGB", (size, size), (114, 114, 114))
    canvas.paste(im, (0, 0))
    a = np.array(canvas, dtype=np.float32).transpose(2, 0, 1).copy() / 255.0
    target = []
    for line in lab.read_text().splitlines():
        c, x, y, bw, bh = map(float, line.split())
        target.append([c, x * nw, y * nh, bw * nw, bh * nh])
    if len(target) > MAX_BOXES:
        raise ValueError(f"YOLOX scratch smoke supports at most {MAX_BOXES} boxes per image")
    return a, target


def _iou(a, b):
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    intersection = max(0, min(ax + aw, bx + bw) - max(ax, bx)) * max(0, min(ay + ah, by + bh) - max(ay, by))
    union = aw * ah + bw * bh - intersection
    return intersection / union if union > 0 else 0


def _mean(values):
    return sum(values) / len(values) if values else 0.0


class YoloXScratchBackend:
    """Bound pilot with random initialization, official Nano architecture, distinct UI model name."""

    def __init__(self, verified_revision):
        if verified_revision != YOLOX_COMMIT:
            raise ValueError("YOLOX scratch needs the exact operator-verified official release")
        self.imports = _imports()
        self.provenance = {"name": "yolox-scratch", "version": YOLOX_RELEASE, "sourceCommit": YOLOX_COMMIT,
                           "licenseMode": "apache-2.0-source-only", "weights": "random initialization",
                           "device": "cpu", "optimizer": "AdamW", "learningRate": 0.001,
                           "precisionRecallDefinition": "Fixed confidence 0.01, IoU 0.50. Macro across classes present. Random-init smoke is not evidence of the dataset's learnability."}
        self.checkpoint_sha = None

    def train(self, data, output, config):
        if config.mode != "pilot" or config.epochs != 1 or config.max_images_per_split > 500:
            raise ValueError("YOLOX scratch is a one-epoch pipeline smoke capped at 500 images per split")
        np, torch, *_ = self.imports
        names, files = _items(data, "train")
        seed = np.random.default_rng(config.seed)
        torch.manual_seed(config.seed)
        torch.set_num_threads(2)
        model = _model(len(names), self.imports).train()
        optimizer = torch.optim.AdamW(model.parameters(), lr=0.001)
        for offset in range(0, len(files), 4):
            if offset == 0:
                order = seed.permutation(len(files))
            span = [files[i] for i in order[offset:offset + 4]]
            pairs = [_read(p, config.image_size, self.imports) for p in span]
            inputs = torch.from_numpy(np.stack([x for x, _ in pairs]))
            target = np.zeros((len(pairs), MAX_BOXES, 5), dtype=np.float32)
            for i, (_, rows) in enumerate(pairs):
                if rows:
                    target[i, :len(rows), :] = rows
            optimizer.zero_grad(set_to_none=True)
            loss = model(inputs, torch.from_numpy(target))["total_loss"]
            if not torch.isfinite(loss):
                raise ValueError("YOLOX scratch produced a non-finite training loss")
            loss.backward()
            optimizer.step()
        output.mkdir()
        p = output / "generated-yolox-nano.pt"
        torch.save(model.state_dict(), p)
        self.checkpoint_sha = _sha(p)
        return p

    def evaluate(self, checkpoint, data, split, output, config):
        if split != "val" or not self.checkpoint_sha or _sha(checkpoint) != self.checkpoint_sha:
            raise ValueError("YOLOX scratch only validates on its freshly trained state; holdout remains sealed")
        np, torch, _, _, COCO, COCOeval, _, _, _, postprocess = self.imports
        names, files = _items(data, split)
        model = _model(len(names), self.imports).eval()
        model.load_state_dict(torch.load(checkpoint, map_location="cpu", weights_only=True))
        ground, predictions, annotations = [], [], []
        for i, path in enumerate(files, 1):
            image, labels = _read(path, config.image_size, self.imports)
            ground.append({"id": i, "width": config.image_size, "height": config.image_size})
            for c, x, y, w, h in labels:
                annotations.append({"id": len(annotations) + 1, "image_id": i, "category_id": int(c) + 1,
                                    "bbox": [x - w / 2, y - h / 2, w, h], "area": w * h, "iscrowd": 0})
            with torch.inference_mode():
                raw = model(torch.from_numpy(image[None, ...]))
                rows = postprocess(raw, len(names), conf_thre=0.001, nms_thre=0.65, class_agnostic=False)[0]
            if rows is not None:
                chosen = sorted(rows.tolist(), key=lambda x: x[4] * x[5], reverse=True)[:100]
                for x0, y0, x1, y1, obj, cls, cid in chosen:
                    coords = (x0, y0, x1, y1, obj, cls)
                    if not all(map(math.isfinite, coords)):
                        raise ValueError("YOLOX scratch produced a non-finite prediction")
                    size = config.image_size
                    x0, y0, x1, y1 = (min(size, max(0, x)) for x in (x0, y0, x1, y1))
                    if x1 > x0 and y1 > y0:
                        predictions.append({"image_id": i, "category_id": int(cid) + 1, "score": obj * cls,
                                            "bbox": [x0, y0, x1 - x0, y1 - y0]})
        cats = sorted({a["category_id"] for a in annotations})
        precision, recall, aps, aps50 = [], [], [], []
        rows = []
        with contextlib.redirect_stdout(io.StringIO()):
            coco = COCO()
            coco.dataset = {"info": {}, "images": ground, "annotations": annotations,
                            "categories": [{"id": i, "name": names[i - 1]} for i in cats]}
            coco.createIndex()
            eval = None
            if predictions:
                supported = [p for p in predictions if p["category_id"] in cats]
                if supported:
                    eval = COCOeval(coco, coco.loadRes(supported), "bbox")
                    eval.evaluate()
                    eval.accumulate()
            for j, cid in enumerate(cats):
                examples = [a for a in annotations if a["category_id"] == cid]
                by_image = {}
                for g in examples:
                    by_image.setdefault(g["image_id"], []).append(g)
                p = [a for a in predictions if a["category_id"] == cid and a["score"] >= FIXED_SCORE]
                matched, tp = set(), 0
                for candidate in sorted(p, key=lambda x: x["score"], reverse=True):
                    candidates = [(a["id"], _iou(a["bbox"], candidate["bbox"]))
                                  for a in by_image.get(candidate["image_id"], []) if a["id"] not in matched]
                    if candidates and (best := max(candidates, key=lambda a: a[1]))[1] >= .5:
                        matched.add(best[0])
                        tp += 1
                pr, rc = tp / len(p) if p else 0.0, tp / len(examples)
                if eval is None:
                    ap, ap50 = 0.0, 0.0
                else:
                    data_array = eval.eval["precision"][:, :, j, 0, -1]
                    valid, first = data_array[data_array >= 0], data_array[0, :][data_array[0, :] >= 0]
                    ap = float(valid.mean()) if valid.size else 0.0
                    ap50 = float(first.mean()) if first.size else 0.0
                precision.append(pr)
                recall.append(rc)
                aps.append(ap)
                aps50.append(ap50)
                rows.append({"id": cid - 1, "mAP50": ap50, "mAP50_95": ap, "precision": pr, "recall": rc})
        return {"mAP50": _mean(aps50), "mAP50_95": _mean(aps), "precision": _mean(precision),
                "recall": _mean(recall), "perClass": rows}
