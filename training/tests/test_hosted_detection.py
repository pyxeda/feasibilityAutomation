import hashlib
import io
import json
import sys
import tarfile
import tempfile
import time
import unittest
import zipfile
from pathlib import Path

from PIL import Image


ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from training.hosted_detection import Trainer, restore_resume_archive, save_resume_archive, validate_config
from training.hosted_detection_job import _extract, classes_from_yaml


class HostedDetectionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.key = b"secret" * 12
        self.lineage = {"runId": "run1", "config": {"mode": "full"}, "inputs": {"dataset.zip": "a" * 64}}

    def valid_resume(self):
        out = self.home / "original"
        weights = out / "fit" / "detector" / "weights"
        weights.mkdir(parents=True)
        (weights / "last.pt").write_bytes(b"checkpoint")
        (weights / "best.pt").write_bytes(b"best")
        (out / "section-state.json").write_text(json.dumps({"checkpointRelative": "detector/weights/last.pt"}))
        tar = self.home / "resume.tar"
        save_resume_archive(out, tar, self.lineage, self.key)
        return tar

    def test_resume_roundtrip_and_scope_bind(self):
        tar = self.valid_resume()
        out = self.home / "restored"
        restore_resume_archive(tar, out, self.lineage, self.key)
        self.assertEqual((out / "fit/detector/weights/last.pt").read_bytes(), b"checkpoint")
        for change in ({"runId": "other"}, {"config": {"mode": "pilot"}}, {"inputs": {}}):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "different run"):
                restore_resume_archive(tar, self.home / ("bad-" + next(iter(change))), {**self.lineage, **change}, self.key)

    def test_resume_rejects_mutated_model_and_wrong_signer(self):
        tar = self.valid_resume()
        with self.assertRaisesRegex(ValueError, "signature"):
            restore_resume_archive(tar, self.home / "wrong-signer", self.lineage, b"other signing key" * 3)
        with tarfile.open(tar, "r:") as f:
            payload_pos = f.getmember("fit/detector/weights/last.pt").offset_data
        with tar.open("r+b") as f:
            f.seek(payload_pos)
            f.write(b"X")
        with self.assertRaisesRegex(ValueError, "did not match"):
            restore_resume_archive(tar, self.home / "mutated", self.lineage, self.key)

    def test_untrusted_tar_link_never_extracts(self):
        tar = self.home / "bad.tar"
        with tarfile.open(tar, "w") as f:
            t = tarfile.TarInfo("signed-resume.json")
            t.type = tarfile.SYMTYPE
            t.linkname = "/etc/passwd"
            f.addfile(t)
        with self.assertRaisesRegex(ValueError, "signed checkpoint"):
            restore_resume_archive(tar, self.home / "bad", self.lineage, self.key)

    def test_zip_traversal_and_duplicate_case_rejected(self):
        for entries in (("../secret.jpg",), ("x.JPG", "X.jpg")):
            tar = self.home / (str(len(entries)) + ".zip")
            with zipfile.ZipFile(tar, "w") as z:
                for e in entries:
                    z.writestr(e, b"fake")
            with self.assertRaises(ValueError):
                _extract(tar, self.home / ("zip" + str(len(entries))))

    def test_yaml_reads_class_names_only_and_rejects_aliases_or_commands(self):
        f = self.home / "data.yaml"
        f.write_text("train: https://example.invalid/ignored\nval: /etc/passwd\nnames: {0: cup, 1: bag}\nnc: 2\n")
        self.assertEqual(classes_from_yaml(self.home), ["cup", "bag"])
        for raw in ("names: &a [*a]\n", "names: [cup]\ndownload: arbitrary command\n", "names: {1: lost}\n"):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                f.write_text(raw)
                classes_from_yaml(self.home)

    def test_staging_auth_cancellation_and_runtime_gate(self):
        t = Trainer({"YOLO_TRAINER_TOKEN": "x" * 45, "YOLO_CHECKPOINT_SIGNING_KEY": "y" * 45})
        self.addCleanup(__import__("shutil").rmtree, t.work, True)
        self.assertFalse(t.auth("Bearer false"))
        self.assertTrue(t.auth("Bearer " + "x" * 45))
        self.assertTrue(t.health()["preflight"])
        self.assertFalse(t.health()["ready"])
        code, staged = t.put("test", "dataset.zip", io.BytesIO(b"staged payload"), 14)
        self.assertEqual(code, 200)
        self.assertEqual(staged["sha256"], hashlib.sha256(b"staged payload").hexdigest())
        self.assertEqual(t.put("other", "dataset.zip", io.BytesIO(b"x"), 1)[0], 409)
        self.assertEqual(t.start("test", {"runId": "test", "config": {"mode": "pilot"}})[0], 503)
        self.assertEqual(t.stop("test")[0], 202)
        self.assertEqual(t.snapshot()["status"], "cancelled")
        self.assertEqual(t.start("test", {"runId": "test", "config": {"mode": "preflight"}})[0], 409)

    def test_hosted_preflight_valid_fixture_without_model(self):
        t = Trainer({"PATH": str(Path(sys.executable).parent), "YOLO_TRAINER_TOKEN": "x" * 45})
        self.addCleanup(__import__("shutil").rmtree, t.work, True)
        packed = io.BytesIO()
        with zipfile.ZipFile(packed, "w") as z:
            z.writestr("data.yaml", "names: [detected]\n")
            for i, split in enumerate(("train", "valid", "test")):
                img = io.BytesIO()
                Image.new("RGB", (24, 24), (i, 20, 80)).save(img, format="PNG")
                z.writestr(f"{split}/images/{i}.png", img.getvalue())
                z.writestr(f"{split}/labels/{i}.txt", "0 .5 .5 .3 .3\n")
        content = packed.getvalue()
        self.assertEqual(t.put("run1", "dataset.zip", io.BytesIO(content), len(content))[0], 200)
        self.assertEqual(t.start("run1", {"runId": "run1", "config": {"mode": "preflight"}})[0], 202)
        deadline = time.monotonic() + 15
        while t.snapshot()["status"] == "running" and time.monotonic() < deadline:
            time.sleep(0.05)
        d = t.snapshot()
        self.assertEqual(d["status"], "completed", d)
        self.assertEqual(d["artifacts"], ["results.json"])
        report = json.loads(t.artifacts["results.json"].read_text())
        self.assertEqual(report["status"], "validated")
        self.assertEqual(report["fullSplitCounts"]["test"]["images"], 1)

    def test_config_rejects_unsupported_and_full_requires_review(self):
        for config in ({"mode": "full"}, {"mode": "pilot", "sectionSeconds": 30}, {"model": "unapproved"}, {"registry": "https://example.invalid"}):
            with self.subTest(config=config), self.assertRaises(ValueError):
                validate_config(config)
        self.assertEqual(validate_config({"mode": "full", "reviewedGroups": True})["sectionSeconds"], 3600)


if __name__ == "__main__":
    unittest.main()
