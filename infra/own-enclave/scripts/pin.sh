#!/usr/bin/env bash
# Replaces PIN-ME placeholders with real digests: pin.sh <node-image-digest> <enclave-image-digest> <llama-image-digest> <model-sha256>
# (digests as sha256:... from the registry; the model hash from a download you verified yourself).
set -euo pipefail
cd "$(dirname "$0")/.."
[ $# -eq 4 ] || { echo "usage: pin.sh <node-digest> <enclave-digest> <llama-digest> <model-sha256>" >&2; exit 2; }
for d in "$1" "$2" "$3"; do [[ "$d" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "bad digest $d" >&2; exit 1; }; done
[[ "$4" =~ ^[0-9a-f]{64}$ ]] || { echo "bad model hash" >&2; exit 1; }
sed -i "s#node:22-slim@sha256:PIN-ME#node:22-slim@$1#" Dockerfile
sed -i "s#r0-enclave@sha256:PIN-ME#r0-enclave@$2#g; s#r0-llama-server@sha256:PIN-ME#r0-llama-server@$3#; s#MODEL_SHA256: \"PIN-ME\"#MODEL_SHA256: \"$4\"#" docker-compose.yml
grep -n 'PIN-ME' Dockerfile docker-compose.yml && exit 1 || echo "pinned; compose hash: $(sha256sum docker-compose.yml | cut -d' ' -f1)"
