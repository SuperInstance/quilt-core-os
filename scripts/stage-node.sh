#!/usr/bin/env bash
# scripts/stage-node.sh — stage the Node runtime that the snap ships.
#
# Usage: scripts/stage-node.sh <amd64|arm64|armhf> [output-dir]
#
# The snap has to carry its own Node.  The base (core24) offers nodejs
# 18.19.1 as a *build* package, and a build package never reaches the
# runtime -- so the snap would have shipped without a JavaScript
# runtime at all, and every app in it would die on "node: not found".
# package.json asks for node >= 22.5.0 because src/state.ts uses the
# built-in node:sqlite module, so the snap cannot make do with the
# base's 18.
#
# The archive is pinned by version and SHA256: a build either uses
# exactly this Node or fails.  Measured: node v22.24.0 publishes
# linux-x64, linux-arm64 and linux-armv7l archives, and node:sqlite
# landed in 22.5.
#
# The result is a directory that snap/snapcraft.yaml stages as
# opt/node/.

set -euo pipefail

NODE_VERSION="${NODE_VERSION:-22.24.0}"

# Architecture -> the suffix nodejs.org uses in the archive name, and
# the SHA256 of that .tar.gz (nodejs.org/dist/v22.24.0/SHASUMS256.txt).
case "${1:-}" in
  amd64)
    NODE_ARCH=x64
    SHA256=041b90ba23e6cdf953295aa9eb437e4eba1e161eb492d52b63c1860ae428a463
    ;;
  arm64)
    NODE_ARCH=aarch64
    SHA256=c43161714546e5d65752727747aa2cec49248b03429bc26d406a8c1b097cee85
    ;;
  armhf)
    NODE_ARCH=armv7l
    SHA256=3346a150f211a3213997c5c7343d025fb530323974a9e12c904cbf15d57e5d2e
    ;;
  *)
    echo "usage: $0 <amd64|arm64|armhf> [output-dir]" >&2
    exit 2
    ;;
esac

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${2:-${REPO_ROOT}/node-runtime}"
URL="https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${NODE_ARCH}.tar.gz"

TMP="$(mktemp -d)"
cleanup() {
  python3 -c "import shutil,sys; shutil.rmtree(sys.argv[1], ignore_errors=True)" "$TMP"
}
trap cleanup EXIT

echo "[stage-node] node v${NODE_VERSION} linux-${NODE_ARCH} (${1})" >&2
curl -fsSL --retry 3 --retry-delay 2 -o "${TMP}/node.tar.gz" "$URL"
echo "${SHA256}  ${TMP}/node.tar.gz" | sha256sum -c - >/dev/null
echo "[stage-node] sha256 matches the pinned value" >&2

python3 -c "import shutil,sys; shutil.rmtree(sys.argv[1], ignore_errors=True)" "$OUT_DIR"
mkdir -p "$OUT_DIR"
tar -xzf "${TMP}/node.tar.gz" -C "$OUT_DIR" --strip-components=1

# The headers and the docs are not needed to run the daemon, and they
# are most of the unpacked size.
python3 -c "import shutil,sys; [shutil.rmtree(p, ignore_errors=True) for p in sys.argv[1:]]" \
  "$OUT_DIR/include" "$OUT_DIR/share"

echo "[stage-node] staged $(du -sh "$OUT_DIR" | cut -f1) into $OUT_DIR" >&2
