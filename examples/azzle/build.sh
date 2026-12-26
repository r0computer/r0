#!/bin/sh
# Builds the example into one file with the repo's bundler. Run from the repo root after `npm ci`.
#   dist/r0-azzle.mjs: for running from this repository (npm packages loaded from node_modules)
#   package/bin/r0-azzle.mjs: the published @r0computer/azzle, everything in one file (licences next to it)
set -e
node scripts/bundle-node.mjs examples/azzle/src/cli.ts examples/azzle/dist/r0-azzle.mjs
node scripts/bundle-node.mjs examples/azzle/src/cli.ts examples/azzle/package/bin/r0-azzle.mjs --all
chmod +x examples/azzle/package/bin/r0-azzle.mjs
