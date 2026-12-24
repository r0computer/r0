#!/bin/sh
# Builds the example into one file with the repo's bundler. Run from the repo root after `npm ci`.
set -e
node scripts/bundle-node.mjs examples/azzle/src/cli.ts examples/azzle/dist/r0-azzle.mjs
