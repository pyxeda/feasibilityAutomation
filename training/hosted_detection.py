"""Private YOLO trainer HTTP bridge. Single invocation; durable storage is owned by the Worker."""
from __future__ import annotations

import hashlib
import hmac
import importlib.util
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path, PurePosixPath
from urllib.parse import parse_qs, urlsplit

from training.object_detection import DetectionConfig, MODELS, UltralyticsBackend, _ensure_config
from training.hosted_yolox import YOLOX_COMMIT

MIB = 1024**2
MAX_ARCHIVE = 2 * 1024 * MIB
STAGING_DISK_RESERVE = 384 * MIB
MAX_RESUME = 1024 * MIB
MAX_JSON = 8 * MIB
MAX_GROUPS = 16 * MIB
MAX_REPORT = 2 * MIB
LIMITS = {"dataset.zip": MAX_ARCHIVE, "manifest.json": MAX_JSON, "groups.csv": MAX_GROUPS, "resume.tar": MAX_RESUME}
RUN_ID = re.compile(r"[A-Za-z0-9_-]{1,100}\Z", re.ASCII)
KEY_RE = re.compile(r"[0-9a-f]{64}\Z", re.ASCII)
RESUME_PATH = re.compile(r"[A-Za-z0-9_-]{1,100}/weights/last\.pt\Z", re.ASCII)
SHA_FIELDS = {"dataset.zip", "manifest.json", "groups.csv"}
STATUS_TERMINAL = {"paused", "completed", "failed", "cancelled"}
INPUT_TYPES = set(LIMITS)
ARTIFACTS = {"results.json", "resume.tar"}


def clipping(value, default="", limit=600):
    return "".join(x if x.isprintable() else " " for x in str(value))[:limit] or default


def canonical(obj):
    return json.dumps(obj, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def read_json(file, limit):
    with file.open("rb") as stream:
        b = stream.read(limit + 1)
    if len(b) > limit:
        raise ValueError("JSON exceeds the configured limit")
    return json.loads(b)


def sha256(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def validate_config(config):
    if not isinstance(config, dict):
        raise ValueError("Invalid run settings")
    keys = {"model", "mode", "epochs", "imageSize", "seed", "maxImagesPerSplit", "sectionSeconds",
            "maxRunSeconds", "classes", "reviewedGroups", "removeOverlap"}
    if set(config) - keys:
        raise ValueError("Unknown run setting")
    mode = config.get("mode", "pilot")
    c = DetectionConfig(config.get("model", "yolo26n"), mode, config.get("epochs", 1),
                        config.get("imageSize", 320), config.get("seed", 42),
                        config.get("maxImagesPerSplit", 200 if mode == "pilot" else 0))
    _ensure_config(c)
    section = config.get("sectionSeconds", 3600 if mode == "full" else 0)
    hard = config.get("maxRunSeconds", 7200 if mode == "full" else 3600)
    review, remove = config.get("reviewedGroups", False), config.get("removeOverlap", False)
    classes = config.get("classes")
    cfg_ok = type(section) is int and type(hard) is int and type(review) is bool and type(remove) is bool
    if not cfg_ok or not 30 <= hard <= 14400 or not 0 <= section <= (hard - 30) or (mode != "full" and section):
        raise ValueError("Invalid section or wall-clock limit")
    if mode == "full" and not review:
        raise ValueError("Full evaluation requires confirmed reviewed scene groups")
    if classes is not None and (not isinstance(classes, list) or not 1 <= len(classes) <= 200
        or any(not isinstance(x, str) or not x.strip() or len(x) > 100 or any(ord(y) < 32 for y in x) for x in classes)
        or len({x.strip().casefold() for x in classes}) != len(classes)):
        raise ValueError("Invalid class names")
    return {"mode": mode, "model": c.model, "epochs": c.epochs, "imageSize": c.image_size,
            "seed": c.seed, "maxImagesPerSplit": c.max_images_per_split,
            "sectionSeconds": section, "maxRunSeconds": hard, "classes": classes,
            "reviewedGroups": review, "removeOverlap": remove}


def _limited_copy(src, dest, size, digest=None, guard=lambda: None):
    with dest.open("xb") as target:
        left = size
        while left:
            guard()
            chunk = src.read(min(MIB, left))
            if not chunk:
                raise ValueError("Incomplete input body")
            target.write(chunk)
            if digest is not None:
                digest.update(chunk)
            left -= len(chunk)


def _resume_files(out, state):
    relative = state.get("checkpointRelative")
    if not isinstance(relative, str) or not RESUME_PATH.fullmatch(relative):
        raise ValueError("Unexpected checkpoint location")
    folder = PurePosixPath(relative).parts[0]
    artifacts = {
        "section-state.json": out / "section-state.json",
        f"fit/{relative}": out / "fit" / relative,
        f"fit/{folder}/weights/best.pt": out / "fit" / folder / "weights" / "best.pt",
    }
    metrics = out / "fit" / folder / "results.csv"
    if metrics.is_file():
        artifacts[f"fit/{folder}/results.csv"] = metrics
    return artifacts


def save_resume_archive(out, dest, lineage, key, guard=lambda: None):
    if not key:
        raise ValueError("Hosted checkpoint signing secret is not configured")
    state = read_json(out / "section-state.json", 65536)
    artifacts = _resume_files(out, state)
    files = {}
    for k, p in artifacts.items():
        guard()
        if not p.is_file() or p.is_symlink() or not p.resolve().is_relative_to(out.resolve()):
            raise ValueError("Incomplete checkpoint state; no resume artifact created")
        files[k] = {"size": p.stat().st_size, "sha256": sha256(p)}
    if sum(x["size"] for x in files.values()) > MAX_RESUME - 4 * MIB:
        raise ValueError("Checkpoint exceeds the hosted resume limit")
    meta = {"version": 1, "lineage": lineage, "files": files}
    signed = canonical({"body": meta, "signature": hmac.new(key, canonical(meta), "sha256").hexdigest()})
    import io
    with tarfile.open(dest, mode="x", format=tarfile.USTAR_FORMAT) as archive:
        header = tarfile.TarInfo("signed-resume.json")
        header.size, header.mode = len(signed), 0o600
        archive.addfile(header, io.BytesIO(signed))
        for k, p in artifacts.items():
            header = tarfile.TarInfo(k)
            header.size, header.mode = files[k]["size"], 0o600
            with p.open("rb") as source:
                class GuardedReader:
                    def read(self, size):
                        guard()
                        return source.read(size)
                archive.addfile(header, GuardedReader())


def restore_resume_archive(archive_path, out, lineage, key, guard=lambda: None):
    if not key:
        raise ValueError("Hosted checkpoint signing secret is not configured")
    out.mkdir(mode=0o700)
    with tarfile.open(archive_path, mode="r:", format=tarfile.USTAR_FORMAT) as archive:
        first = archive.next()
        if first is None or first.name != "signed-resume.json" or not first.isfile() or not 0 < first.size <= 65536:
            raise ValueError("Missing signed checkpoint receipt")
        wrapper = json.load(archive.extractfile(first))
        meta, signature = wrapper.get("body"), wrapper.get("signature")
        if (not isinstance(meta, dict) or not isinstance(signature, str)
            or not hmac.compare_digest(signature, hmac.new(key, canonical(meta), "sha256").hexdigest())):
            raise ValueError("Checkpoint signature did not verify")
        if meta.get("version") != 1 or meta.get("lineage") != lineage:
            raise ValueError("Checkpoint belongs to a different run, dataset or configuration")
        files = meta.get("files")
        if not isinstance(files, dict) or not 3 <= len(files) <= 4:
            raise ValueError("Unexpected checkpoint contents")
        allowed = re.compile(r"fit/[A-Za-z0-9_-]{1,100}/(?:weights/(?:last|best)\.pt|results\.csv)\Z", re.ASCII)
        restored = set()
        # Tarfile is used as an iterator only. Do not use extract or extractall.
        while (member := archive.next()) is not None:
            guard()
            n = member.name
            if n == first.name or n in restored or n not in files or (n != "section-state.json" and not allowed.fullmatch(n)):
                raise ValueError("Unexpected checkpoint file")
            item = files[n]
            if not member.isfile() or member.size != item.get("size") or not 0 < member.size <= MAX_RESUME or not KEY_RE.fullmatch(item.get("sha256", "")):
                raise ValueError("Invalid checkpoint file")
            p = out / n
            p.parent.mkdir(parents=True, exist_ok=True)
            digest = hashlib.sha256()
            with archive.extractfile(member) as source:
                _limited_copy(source, p, member.size, digest, guard)
            if digest.hexdigest() != item["sha256"]:
                raise ValueError("Checkpoint bytes did not match the signed receipt")
            restored.add(n)
        if restored != set(files):
            raise ValueError("Checkpoint artifact is incomplete")
    state = read_json(out / "section-state.json", 65536)
    if restored != set(_resume_files(out, state)):
        raise ValueError("Checkpoint is missing required state")
    # The runner restages and verifies immutable source inputs on every invocation.
    (out / "fit-data").mkdir()


class Trainer:
    def __init__(self, env=None):
        self.env = env if env is not None else os.environ
        self.token = self.env.get("YOLO_TRAINER_TOKEN", "")
        self.key = self.env.get("YOLO_CHECKPOINT_SIGNING_KEY", "").encode("utf-8")
        if len(self.key) < 32:
            self.key = b""
        self.registry = Path(self.env["YOLO_MODEL_REGISTRY"]) if self.env.get("YOLO_MODEL_REGISTRY") else None
        self.work = Path(tempfile.mkdtemp(prefix="detection-host-"))
        self.lock = threading.RLock()
        self.events = []
        self.inputs = {}
        self.run_id = None
        self.status = "idle"
        self.uploading = False
        self.cancel = threading.Event()
        self.error = None
        self.error_code = None
        self.proc = None
        self.request = None
        self.artifacts = {}

    def auth(self, supplied):
        return len(self.token) >= 32 and isinstance(supplied, str) and hmac.compare_digest(
            supplied.encode("utf-8"), ("Bearer " + self.token).encode("utf-8"))

    def health(self):
        models = []
        spec = str(self.registry) if self.registry else None
        if spec:
            for model in MODELS:
                try:
                    UltralyticsBackend(self.registry, model)
                except (OSError, ValueError, ImportError, TypeError, AttributeError, KeyError):
                    continue
                models.append(model)
        exact = tuple(models)
        scratch = (self.env.get("YOLOX_SOURCE_COMMIT") == YOLOX_COMMIT and
                   all(importlib.util.find_spec(pkg) is not None for pkg in ("yolox", "torch", "torchvision", "pycocotools")))
        if scratch:
            models.append("yolox-nano")
        return {"ok": True, "preflight": True, "ready": bool(models),
                "backend": "mixed" if exact and scratch else "ultralytics" if exact else "yolox-scratch" if scratch else None,
                "models": models, "modelModes": {m: ["pilot"] if m == "yolox-nano" else ["pilot", "full"] for m in models},
                "checkpointResume": bool(exact and self.key)}

    def event(self, event):
        if not isinstance(event, dict) or not isinstance(event.get("event"), str):
            return
        fields = {"event", "model", "epochs", "completedEpochs", "targetEpochs", "requestedSeconds", "split", "status"}
        with self.lock:
            self.events.append({k: v for k, v in event.items() if k in fields})

    def snapshot(self, after=0):
        with self.lock:
            events = [{"sequence": index + 1, "event": event} for index, event in enumerate(self.events) if index >= after][:100]
            return {"runId": self.run_id, "status": self.status, "phase": self.events[-1].get("event") if self.events else None,
                    "events": events, "nextCursor": events[-1]["sequence"] if events else after,
                    "error": self.error, "errorCode": self.error_code, "artifacts": sorted(self.artifacts)}

    def put(self, rid, name, data, size):
        if name not in LIMITS or not 0 < size <= LIMITS[name]:
            raise ValueError("Input exceeds its byte limit")
        with self.lock:
            if self.run_id not in (None, rid) or self.status not in {"idle", "staged"} or self.uploading:
                return 409, self.snapshot()
            if size + STAGING_DISK_RESERVE > shutil.disk_usage(self.work).free:
                raise ValueError("Input would exceed this hosted container's free staging disk; use a reviewed subset or a larger container")
            self.run_id = rid
            self.uploading = True
        tmp = self.work / (name + ".part")
        digest = hashlib.sha256()
        try:
            _limited_copy(data, tmp, size, digest)
            tmp.replace(self.work / name)
            with self.lock:
                self.inputs[name] = digest.hexdigest()
                self.status = "staged"
            return 200, {"runId": rid, "status": "staged", "bytes": size, "sha256": digest.hexdigest()}
        finally:
            tmp.unlink(missing_ok=True)
            with self.lock:
                self.uploading = False

    def start(self, rid, body):
        if not isinstance(body, dict) or set(body) - {"runId", "config", "resume"} or body.get("runId") != rid or type(body.get("resume", False)) is not bool:
            raise ValueError("Use one matching runId, config and optional resume flag")
        config = validate_config(body.get("config"))
        resume = body.get("resume", False)
        with self.lock:
            if rid != self.run_id or self.uploading:
                return 409, self.snapshot()
            items = set(self.inputs)
            if self.request is not None:
                if self.request == (rid, config, resume):
                    return (202 if self.status == "running" else 200), self.snapshot()
                return 409, self.snapshot()
            if self.status != "staged":
                return 409, self.snapshot()
            if "dataset.zip" not in items:
                raise ValueError("Stage the dataset ZIP first")
            if "manifest.json" in items and "groups.csv" in items:
                raise ValueError("Choose a reviewed manifest or a reviewed group CSV, not both")
            if config["mode"] == "full" and not items.intersection({"manifest.json", "groups.csv"}):
                raise ValueError("Full evaluation needs a reviewed manifest or group CSV")
            if resume != ("resume.tar" in items) or resume and config["mode"] != "full":
                raise ValueError("Resume requires a signed artifact from a paused full run")
            if config["mode"] != "preflight":
                health = self.health()
                if config["model"] not in health["models"] or (config["sectionSeconds"] or resume) and not self.key:
                    return 503, {"code": "runtime_unavailable",
                                 "error": "Hosted YOLO runtime or signed checkpointing is not configured; use preflight only"}
            self.request = (rid, config, resume)
            self.status = "running"
            threading.Thread(target=self.execute, args=(rid, config, resume), daemon=True).start()
            return 202, self.snapshot()

    def stop(self, rid):
        with self.lock:
            if rid != self.run_id:
                return 404, {"error": "Unknown run"}
            if self.status in STATUS_TERMINAL:
                return 200, self.snapshot()
            if self.uploading:
                return 409, self.snapshot()
            self.cancel.set()
            if self.status == "staged":
                self.status = "cancelled"
            return 202, self.snapshot()

    def kill(self, proc):
        if proc.poll() is not None:
            return
        if os.name == "posix":
            try:
                os.killpg(proc.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
        else:
            proc.terminate()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            if os.name == "posix":
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            else:
                proc.kill()
            proc.wait()

    def execute(self, rid, config, resume):
        deadline = time.monotonic() + config["maxRunSeconds"]
        p = None
        err_code = "resume_artifact_invalid" if resume else "trainer_error"

        def guard():
            if self.cancel.is_set():
                raise InterruptedError()
            if time.monotonic() >= deadline:
                raise TimeoutError("Hosted run reached its wall-clock limit before the next checkpoint could be published")

        out = self.work / "output"
        lineage = {"runId": rid, "config": config,
                   "inputs": {k: v for k, v in self.inputs.items() if k in SHA_FIELDS}}
        child_env = {k: self.env[k] for k in ("PATH", "HOME", "LANG", "TZ", "LD_LIBRARY_PATH", "PYTHONPATH", "YOLO_MODEL_REGISTRY", "YOLOX_SOURCE_COMMIT") if k in self.env}
        child_env.update(PYTHONUNBUFFERED="1", PYTHONDONTWRITEBYTECODE="1", YOLO_OFFLINE="true",
                         YOLO_AUTOINSTALL="false", WANDB_MODE="disabled", OMP_NUM_THREADS="2", MKL_NUM_THREADS="2")
        try:
            # Verify and unpack only bounded signed server output. No model code runs in the HTTP process.
            if resume:
                self.event({"event": "restoring-checkpoint"})
                restore_resume_archive(self.work / "resume.tar", out, lineage, self.key, guard)
                (self.work / "resume.tar").unlink()
            guard()
            err_code = "trainer_error"
            (self.work / "run-config.json").write_bytes(canonical(config))
            p = subprocess.Popen([sys.executable, "-m", "training.hosted_detection_job", str(self.work),
                                  *(("--resume",) if resume else ())],
                                 env=child_env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                 start_new_session=os.name == "posix")
            with self.lock:
                self.proc = p
            def read_events():
                for line in p.stdout:
                    # Third-party stdout is deliberately not persisted or returned to the user.
                    if line.startswith(b'{"event":') and len(line) <= 4096:
                        try:
                            self.event(json.loads(line))
                        except ValueError:
                            pass
            watcher = threading.Thread(target=read_events, daemon=True)
            watcher.start()
            while p.poll() is None:
                self.cancel.wait(0.2)
                guard()
            watcher.join(timeout=2)
            p.stdout.close()
            if p.returncode:
                failure = self.work / "failure.json"
                detail = read_json(failure, 4096) if failure.is_file() else {}
                err_code = detail.get("code") if detail.get("code") in {"dataset_invalid", "trainer_error"} else "trainer_error"
                raise RuntimeError(clipping(detail.get("error") or "Trainer process exited before producing a receipt"))
            guard()
            report = out / "results.json"
            status = read_json(report, MAX_REPORT).get("status")
            if status == "validated" and config["mode"] == "preflight":
                status = "completed"
            elif status not in {"completed", "paused"}:
                raise ValueError("Trainer result status did not match the requested mode")
            products = {"results.json": report}
            if status == "paused":
                save_resume_archive(out, self.work / "out-resume.tar.tmp", lineage, self.key, guard)
                products["resume.tar"] = self.work / "out-resume.tar"
                (self.work / "out-resume.tar.tmp").replace(products["resume.tar"])
            guard()
            with self.lock:
                if self.cancel.is_set():
                    self.status = "cancelled"
                else:
                    self.status, self.artifacts = status, products
        except InterruptedError:
            with self.lock:
                self.status = "cancelled"
        except (OSError, ValueError, RuntimeError, tarfile.TarError, TypeError, KeyError, AttributeError) as err:
            with self.lock:
                self.status = "failed"
                self.error = clipping(err).replace(str(self.work), "<run>")
                self.error_code = "deadline_exceeded" if isinstance(err, TimeoutError) else err_code
        finally:
            if p is not None:
                self.kill(p)
                p.stdout.close()
            with self.lock:
                self.proc = None


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"
    timeout = 120

    def log_message(self, *_):
        return

    @property
    def trainer(self):
        return self.server.trainer

    def reply(self, code, body):
        data = canonical(body)
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def parts(self):
        return urlsplit(self.path).path.strip("/").split("/")

    def authorize(self):
        if not self.trainer.auth(self.headers.get("Authorization")):
            self.reply(401, {"error": "Unauthorized"})
            return False
        return True

    def do_GET(self):
        if not self.authorize():
            return
        path = self.parts()
        if path == ["health"]:
            return self.reply(200, self.trainer.health())
        if path[:2] != ["v1", "runs"] or len(path) not in (3, 5) or path[2] != self.trainer.run_id:
            return self.reply(404, {"error": "Unknown run"})
        if len(path) == 3:
            try:
                after = int(parse_qs(urlsplit(self.path).query).get("after", ["0"])[0])
                if not 0 <= after <= 1_000_000:
                    raise ValueError()
            except ValueError:
                return self.reply(400, {"error": "Invalid event cursor"})
            return self.reply(200, self.trainer.snapshot(after))
        if path[3] != "artifacts" or path[4] not in ARTIFACTS:
            return self.reply(404, {"error": "Unknown artifact"})
        with self.trainer.lock:
            item = self.trainer.artifacts.get(path[4])
        if item is None or not item.is_file():
            return self.reply(404, {"error": "Artifact is not ready"})
        self.send_response(200)
        self.send_header("Content-Type", "application/json" if path[4] == "results.json" else "application/x-tar")
        self.send_header("Content-Length", str(item.stat().st_size))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            with item.open("rb") as source:
                shutil.copyfileobj(source, self.wfile, MIB)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_PUT(self):
        if not self.authorize():
            return
        path = self.parts()
        if len(path) != 5 or path[:2] != ["v1", "runs"] or not RUN_ID.fullmatch(path[2]) or path[3] != "input" or path[4] not in INPUT_TYPES:
            return self.reply(404, {"error": "Unknown input"})
        if self.headers.get("Transfer-Encoding"):
            return self.reply(411, {"error": "Use a bounded Content-Length"})
        try:
            size = int(self.headers.get("Content-Length", "0"))
            code, body = self.trainer.put(path[2], path[4], self.rfile, size)
            return self.reply(code, body)
        except (OSError, ValueError) as err:
            return self.reply(400, {"code": "invalid_input", "error": clipping(err)})

    def do_POST(self):
        if not self.authorize():
            return
        path = self.parts()
        if path != ["v1", "runs"]:
            return self.reply(404, {"error": "Unknown endpoint"})
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if self.headers.get("Transfer-Encoding") or not 0 < size <= 65536:
                return self.reply(411, {"error": "Use a bounded Content-Length"})
            body = json.loads(self.rfile.read(size))
            rid = body.get("runId") if isinstance(body, dict) else None
            if not isinstance(rid, str) or not RUN_ID.fullmatch(rid):
                raise ValueError("Invalid runId")
            code, payload = self.trainer.start(rid, body)
            return self.reply(code, payload)
        except (OSError, ValueError, TypeError, KeyError, AttributeError) as err:
            return self.reply(400, {"code": "invalid_run", "error": clipping(err)})

    def do_DELETE(self):
        if not self.authorize():
            return
        path = self.parts()
        if len(path) != 3 or path[:2] != ["v1", "runs"] or not RUN_ID.fullmatch(path[2]):
            return self.reply(404, {"error": "Unknown run"})
        code, body = self.trainer.stop(path[2])
        return self.reply(code, body)


def main():
    server = ThreadingHTTPServer(("0.0.0.0", 8080), Handler)
    server.trainer = Trainer()
    server.serve_forever()


if __name__ == "__main__":
    main()
