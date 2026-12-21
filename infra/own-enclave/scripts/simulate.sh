#!/usr/bin/env bash
# Runs the enclave service locally in labelled simulation mode (no TDX, no model: point R0_MODEL_URL at any
# OpenAI-compatible server on this machine). Listens on 127.0.0.1 only. For development; never for users.
set -euo pipefail
cd "$(dirname "$0")/../../.."
node scripts/bundle-node.mjs packages/enclave/src/server.ts dist/enclave/r0-enclave.mjs --all
R0_ENCLAVE_SIMULATED=1 R0_MODEL="${R0_MODEL:-qwen3-4b}" R0_COMPOSE_HASH="$(sha256sum infra/own-enclave/docker-compose.yml | cut -d' ' -f1)" \
  HOST=127.0.0.1 PORT="${PORT:-18443}" node dist/enclave/r0-enclave.mjs
