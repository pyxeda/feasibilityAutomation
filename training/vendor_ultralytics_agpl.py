"""Acquire only the three pinned public upstream checkpoints at build time."""
import hashlib
import json
from pathlib import Path
from urllib.request import urlopen


def main():
    registry = json.loads(Path("registry.ultralytics-agpl.json").read_text())
    root = Path("/opt/yolo")
    (root / "weights").mkdir(parents=True)
    assert registry["license"] == "agpl-compliant"
    assert set(registry["models"]) == {"yolov8n", "yolo26n", "yolo26s"}
    for name, model in registry["models"].items():
        filename = name + ".pt"
        target = root / "weights" / filename
        url = f"https://github.com/ultralytics/assets/releases/download/v8.4.0/{filename}"
        if model["url"] != url or Path(model["path"]) != target:
            raise ValueError("Unexpected upstream checkpoint")
        with urlopen(url, timeout=45) as response, target.open("xb") as out:
            n = 0
            digest = hashlib.sha256()
            while data := response.read(1024 * 1024):
                n += len(data)
                if n > 64 * 1024**2:
                    raise ValueError("Checkpoint exceeds build-time size bound")
                digest.update(data)
                out.write(data)
        if digest.hexdigest() != model["sha256"]:
            raise ValueError("Upstream checksum mismatch")
    (root / "registry.json").write_text(json.dumps(registry))


if __name__ == "__main__":
    main()
