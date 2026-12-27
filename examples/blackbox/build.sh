#!/bin/sh
# Builds blackbox.mjs, one file with everything in it (licences next to it). Run from the repo root after `npm ci`.
set -e
node scripts/bundle-node.mjs examples/blackbox/src/cli.ts examples/blackbox/dist/blackbox.mjs --all
