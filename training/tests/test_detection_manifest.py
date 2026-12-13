import csv
import tempfile
import unittest
from pathlib import Path
from training.detection_manifest import find_pairs, review_groups, clean_split, pilot_subset


class DetectionManifestTest(unittest.TestCase):
    def test_split_layout_and_variant_cleanup(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for split, image in [
                ("train", "field_jpg.rf.ABCDEF01.jpg"), ("train", "other.jpg"),
                ("valid", "validation.jpg"), ("test", "field_jpg.rf.ABCDEF02.jpg"),
            ]:
                image_path = root / split / "images" / image
                label = root / split / "labels" / (image_path.stem + ".txt")
                for p in (image_path, label):
                    p.parent.mkdir(parents=True, exist_ok=True)
                    p.write_text("")
            entries = find_pairs(root)
            self.assertEqual(len(entries), 4)
            cleaned, removed = clean_split(entries)
            self.assertEqual(dict(removed), {"train": 1})
            self.assertEqual({x["split"] for x in cleaned}, {"train", "val", "test"})
            self.assertEqual(len(pilot_subset(cleaned, 42, 1)), 3)
            review = root / "review.csv"
            with review.open("w", newline="") as f:
                w = csv.writer(f)
                w.writerow(["image", "group"])
                w.writerows([e["image"], str(i)] for i, e in enumerate(entries))
            with self.assertRaisesRegex(ValueError, "may not separate"):
                review_groups(entries, review)

    def test_missing_label_is_not_silently_background(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "images/train/example.jpg"
            path.parent.mkdir(parents=True)
            path.touch()
            with self.assertRaisesRegex(ValueError, "Missing"):
                find_pairs(Path(tmp))
