from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image, PngImagePlugin

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from training.object_detection import (  # noqa: E402
    DetectionConfig, SectionPaused, UltralyticsBackend, run_detection, validate_dataset,
)


class MockBackend:
    def __init__(self):
        self.calls = []
        self.provenance = {"name": "mock", "version": "1"}
        self.pause = False
        self.bad_metrics = False

    def train(self, data, output, config):
        self.calls.append("train")
        fields = json.loads(data.read_text())
        assert "test" not in fields and not (output.parent / "score-data").exists()
        output.mkdir(exist_ok=True)
        checkpoint = output / "best.mock"
        checkpoint.write_bytes(b"trusted mock")
        return checkpoint

    def train_section(self, data, output, config, seconds, previous, emit):
        p = self.train(data, output, config)
        if self.pause:
            raise SectionPaused(1 + (previous or {}).get("completedEpochs", 0), "a" * 64)
        return p

    def evaluate(self, checkpoint, data, split, output, config):
        self.calls.append(split)
        assert checkpoint.read_bytes() == b"trusted mock"
        fields = json.loads(data.read_text())
        assert (split == "test") == ("test" in fields)
        return {
            "mAP50": 0.8, "mAP50_95": 0.5, "precision": 0.82,
            "recall": float("nan") if self.bad_metrics else 0.75,
            "perClass": [{"id": i, "mAP50": 0.8, "mAP50_95": 0.5, "precision": 0.82, "recall": 0.75} for i in range(2)],
        }


class ObjectDetectionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.dataset = self.root / "data"
        self.dataset.mkdir()
        self.manifest = self.root / "manifest.json"
        self.output = self.root / "output"
        self.doc = {"version": 1, "classes": ["cup", "bag"], "images": []}
        counter = 0
        for split in ("train", "val", "test"):
            for cls in (0, 1, None):
                counter += 1
                image = f"i{counter}.png"
                label = f"i{counter}.txt" if cls is not None else None
                Image.new("RGB", (20, 20), (counter, 63, 127)).save(self.dataset / image)
                if label:
                    (self.dataset / label).write_text(f"{cls} .5 .5 .4 .4\n")
                self.doc["images"].append({"image": image, "label": label, "split": split, "group": "scene-" + str(counter)})
        self.write_manifest()

    def write_manifest(self):
        self.manifest.write_text(json.dumps(self.doc))

    def run_config(self, config, backend=None, **kwargs):
        return run_detection(self.dataset, self.manifest, self.output, config, backend, **kwargs)

    def test_public_cli_preflight_and_digests(self):
        proc = subprocess.run([sys.executable, "-m", "training.object_detection",
            "--dataset-dir", self.dataset, "--manifest", self.manifest,
            "--output-dir", self.output], cwd=ROOT, text=True, capture_output=True)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        data = json.loads((self.output / "results.json").read_text())
        self.assertEqual(data["status"], "validated")
        self.assertEqual(data["task"], "object-detection")
        self.assertEqual(data["fullSplitCounts"]["test"]["backgroundImages"], 1)
        self.assertEqual(data["fullSplitCounts"]["train"]["boxes"], 2)
        self.assertEqual(data["datasetDigest"], data["selectedDigest"])

    def test_full_uses_validation_and_test_for_distinct_steps(self):
        b = MockBackend()
        report = self.run_config(DetectionConfig(mode="full", epochs=2), b)
        self.assertEqual(b.calls, ["train", "val", "test"])
        self.assertEqual(report["holdout"]["mAP50_95"], 0.5)
        self.assertEqual(report["validation"]["perClass"][1]["name"], "bag")
        self.assertEqual(len(list((self.output / "score-data" / "images").iterdir())), 1)

    def test_pilot_preserves_test_and_picks_both_classes_under_cap(self):
        b = MockBackend()
        report = self.run_config(DetectionConfig(max_images_per_split=2), b)
        self.assertEqual(b.calls, ["train", "val"])
        self.assertIsNone(report["holdout"])
        self.assertEqual(report["evaluatedSplitCounts"]["val"]["images"], 2)
        self.assertEqual(report["evaluatedSplitCounts"]["val"]["boxes"], 2)
        self.assertNotEqual(report["datasetDigest"], report["selectedDigest"])
        self.assertFalse((self.output / "score-data").exists())

    def test_pilot_cannot_use_more_than_one_epoch_or_an_unbounded_sample(self):
        for cfg in (DetectionConfig(epochs=2, max_images_per_split=2), DetectionConfig(), DetectionConfig(max_images_per_split=1001)):
            with self.subTest(cfg=cfg), self.assertRaises(ValueError):
                self.run_config(cfg, MockBackend())

    def test_group_overlap_is_rejected_even_with_case_and_space_changes(self):
        self.doc["images"][3]["group"] = " " + self.doc["images"][0]["group"].upper() + " "
        self.write_manifest()
        with self.assertRaisesRegex(ValueError, "group overlaps"):
            validate_dataset(self.dataset, self.manifest)

    def test_exact_image_overlap_rejected_even_if_group_is_distinct(self):
        shutil.copyfile(self.dataset / "i1.png", self.dataset / "i4.png")
        with self.assertRaisesRegex(ValueError, "duplicate occurs"):
            validate_dataset(self.dataset, self.manifest)

    def test_same_pixels_with_different_metadata_rejected_across_splits(self):
        from training.object_detection import _sha
        a, b = (self.dataset / x for x in ("i1.png", "i4.png"))
        commentary = PngImagePlugin.PngInfo()
        commentary.add_text("Comment", "different bytes")
        with Image.open(a) as source:
            source.save(b, pnginfo=commentary)
        self.assertNotEqual(_sha(a), _sha(b))
        with self.assertRaisesRegex(ValueError, "decoded-pixel image duplicate"):
            validate_dataset(self.dataset, self.manifest)

    def test_paths_escaping_and_symlinks_rejected(self):
        self.doc["images"][0]["image"] = "../i1.png"
        self.write_manifest()
        with self.assertRaisesRegex(ValueError, "Invalid relative"):
            validate_dataset(self.dataset, self.manifest)
        (self.dataset / "link.png").symlink_to(self.dataset / "i1.png")
        self.doc["images"][0]["image"] = "link.png"
        self.write_manifest()
        with self.assertRaisesRegex(ValueError, "Symlinks"):
            validate_dataset(self.dataset, self.manifest)

    def test_polygons_nan_illegal_class_and_out_of_bounds_fail_closed(self):
        for bad in ("0 .1 .1 .2 .2 .3 .3", "0 NaN .5 .4 .4", "2 .5 .5 .4 .4", "0 .1 .5 .4 .4"):
            with self.subTest(bad=bad):
                (self.dataset / "i1.txt").write_text(bad)
                with self.assertRaises(ValueError):
                    validate_dataset(self.dataset, self.manifest)

    def test_registry_rejects_license_or_package_pin(self):
        registry = self.root / "registry.json"
        registry.write_text(json.dumps({"license": "unset", "ultralyticsVersion": "1"}))
        with self.assertRaisesRegex(ValueError, "license"):
            UltralyticsBackend(registry, "yolo26n")
        registry.write_text(json.dumps({"license": "agpl-compliant", "ultralyticsVersion": "1"}))
        with patch("importlib.metadata.version", return_value="2"), self.assertRaisesRegex(ValueError, "operator pin"):
            UltralyticsBackend(registry, "yolo26n")

    def test_bad_metrics_are_never_final_results_and_never_touch_test(self):
        b = MockBackend()
        b.bad_metrics = True
        with self.assertRaisesRegex(ValueError, "non-finite"):
            self.run_config(DetectionConfig(mode="full"), b)
        self.assertEqual(b.calls, ["train", "val"])
        self.assertFalse((self.output / "results.json").exists())

    def test_waits_between_sections_and_scores_test_only_when_finished(self):
        c = DetectionConfig(mode="full", epochs=4)
        b = MockBackend()
        b.pause = True
        first = self.run_config(c, b, section_seconds=10)
        self.assertEqual(first["status"], "paused")
        self.assertEqual(first["section"]["completedEpochs"], 1)
        self.assertEqual(b.calls, ["train"])
        self.assertFalse((self.output / "score-data").exists())
        second = self.run_config(c, b, section_seconds=10, resume=True)
        self.assertEqual(second["section"]["completedEpochs"], 2)
        b.pause = False
        final = self.run_config(c, b, section_seconds=10, resume=True)
        self.assertEqual(final["status"], "completed")
        self.assertEqual(b.calls, ["train", "train", "train", "val", "test"])
        self.assertFalse((self.output / "section-state.json").exists())

    def test_manual_resume_rejects_settings_and_dataset_mismatch(self):
        c = DetectionConfig(mode="full", epochs=4)
        b = MockBackend()
        b.pause = True
        self.run_config(c, b, section_seconds=10)
        with self.assertRaisesRegex(ValueError, "differ"):
            self.run_config(DetectionConfig(mode="full", image_size=640, epochs=4), b, resume=True)
        (self.dataset / "i1.txt").write_text("0 .5 .5 .2 .2\n")
        with self.assertRaisesRegex(ValueError, "differ"):
            self.run_config(c, b, resume=True)
        self.assertEqual(b.calls, ["train"])


if __name__ == "__main__":
    unittest.main()
