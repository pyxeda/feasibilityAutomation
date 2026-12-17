# Landfills of Portugal v1: manifest-only split audit

This diagnostic reads the exact curated release lists and ZIP directory, not pixels. It does not train or evaluate an image model, assert image reuse rights, write assignment evidence, or change an existing technical result.

Original release: https://zenodo.org/records/18123918 ; publication: https://doi.org/10.1038/s41597-026-08586-1.

For the public release of 139,363,701 bytes, retrieve the final 65,536 bytes from the canonical Zenodo download URL. Require HTTP 206 and Content-Range bytes 139298165–139363700/139363701. Do not use a partial-file result if the origin does not honor the range. Then run:

    python3 research/workshop/portugal-manifest-audit/portugal_manifest_audit.py --release-tail tail.bin

The command verifies both pinned text manifests against their SHA-256 values and outputs group counts and sampling overlap. The tail does not authenticate the entire ZIP; the published archive checksum is separate. The metadata stress test uses 1,000 unstratified random image-level 80/20 draws, not a reconstruction of the paper's evaluation. Its artifact is useful to diagnose leakage risk, not to establish publication readiness or to infer model performance.
