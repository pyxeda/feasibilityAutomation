"""Build-image helper: download exactly the hashed Apache-2.0 YOLOX source tag, never weights."""
import hashlib
import io
import sys
import tarfile
import urllib.request
from pathlib import Path, PurePosixPath

COMMIT = "419778480ab6ec0590e5d3831b3afb3b46ab2aa3"
SHA256 = "b85cfceda3538e3a00f6069192c89a1da7c1e39e77272a3d68d73e0841544fca"
MAX = 32 * 1024**2
URL = f"https://codeload.github.com/Megvii-BaseDetection/YOLOX/tar.gz/{COMMIT}"

if __name__ == "__main__":
    out = Path(sys.argv[1])
    out.mkdir()
    with urllib.request.urlopen(URL, timeout=45) as f:
        if f.geturl() != URL:
            raise ValueError("Unexpected YOLOX source redirect")
        blob = f.read(MAX + 1)
    if len(blob) > MAX or hashlib.sha256(blob).hexdigest() != SHA256:
        raise ValueError("Official YOLOX source digest mismatch")
    found = set()
    with tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as tar:
        for member in tar:
            p = PurePosixPath(member.name)
            if not p.parts or p.parts[0] != "YOLOX-" + COMMIT:
                raise ValueError("Unexpected YOLOX archive prefix")
            inner = p.parts[1:]
            if not inner:
                continue
            if inner[0] == "yolox" and p.suffix == ".py" or inner == ("LICENSE",):
                if not member.isfile() or not 0 < member.size <= 1024**2 or any(q in ("", ".", "..") for q in inner):
                    raise ValueError("Unexpected upstream source entry")
                target = (out.joinpath(*inner) if inner[0] == "yolox" else out / "YOLOX-LICENSE")
                target.parent.mkdir(parents=True, exist_ok=True)
                with tar.extractfile(member) as f, target.open("xb") as dest:
                    dest.write(f.read())
                found.add(inner)
    if not {("LICENSE",), ("yolox", "__init__.py"), ("yolox", "models", "yolox.py")} <= found:
        raise ValueError("Pinned upstream source missing architecture or license")
