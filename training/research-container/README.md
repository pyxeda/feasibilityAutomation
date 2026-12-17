# Single-job offline CPU research container

Private transport for the fixed image probe. Not an internet service. Route only through the authenticated Cloudflare binding, with no public ingress and network egress disabled by the owning container configuration. Staging never fetches URLs. Run with at least 1 GiB RAM and 2 GiB ephemeral disk; enforce a single replica per job and destroy the instance after durable artifact copy or failure. The process never runs caller-provided Python, shell, URLs, or paths. Keep inspected inputs and learner-facing decisions outside the container.

## Contract
- GET /health returns a process-only status, no secrets or job data. Every other route requires Authorization: Bearer <RESEARCH_PROBE_TOKEN>; inject a strong random token separately from code. Container never passes it to its isolated child.
- PUT /input/archive and PUT /input/manifest take fixed Content-Length, X-Job-Id (32 lower-hex or canonical lowercase UUID), X-Content-SHA256 (64 lower-hex). An accepted upload pins the container to that one job, verifies the bytes and stores them under fixed scratch names. Same hash repeats are idempotent. Stream uploads; reject Transfer-Encoding and ambiguous lengths. Caps: 800 MiB archive and 512,000 bytes manifest.
- POST /run with JSON {jobId,archiveSha256,manifestSha256,allowImageSplit:false}. Must match both uploaded hashes. Success is asynchronous HTTP 202; retry can read state but never launches a second experiment. The runner is fixed. The image-split flag must only reflect explicit research approval for an image-level limitation.
- GET /status returns jobId, status (idle/staging/running/complete/failed), error (null or stable error code), and staged input hashes. Never interpret a non-success experiment as no publishable project exists. A failed job requires a new isolated container.
- GET /artifacts/results.json, /artifacts/predictions.csv, /artifacts/split.csv only when complete. The server validates every output file and digest before terminal success. Never send private logs or temporary files downstream.

TCP uploads are bounded by service deadline and socket timeout; the executor also needs a Cloudflare request/TTL budget. Child uses a separate POSIX process group, 180 seconds wall timeout and 175 seconds CPU limit, a 16 MiB per-file limit, and is killed on timeout/shutdown. Failed and finished jobs drop staged input files. Output persists only for that container's lifetime. The worker launcher inherits no service secret. Fixed input conversion fails closed on image and ZIP limits, overlap and likely near-duplicates. JobIds are correlation IDs, not authentication.

## Verification
On the Mac: OPENBLAS_NUM_THREADS=1 /tmp/feasibility-folds-venv/bin/python -m unittest -v.
Docker build requires a running builder and package/base-image registry access; use linux/amd64 for intended Cloudflare build, verify upstream base digest and pinned dependency hashes, then locally smoke a transient instance with network disabled. Neither a Docker image nor deployed network policy is established by the Python tests.
