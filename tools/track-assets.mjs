#!/usr/bin/env node
// r0 track (experimental): make the static files the track page serves under /track/.
//   node tools/track-assets.mjs <compiled circuit json> <crs dir>
// Writes packages/app/public/track/{circuit.json, vk.bin, g1.dat, g2.dat} and prints the SHA-256 pins
// that packages/app/src/lib/trackPins.ts must hold. Rerun after any circuit change.
// circuit: compiled with nargo 1.1.0 from packages/app/track/circuit (deterministic); only abi, bytecode
// and version are kept (no local paths). crs: the first 2^16 BN254 points of the public setup ceremony,
// uncompressed (64 bytes each), and the G2 point.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { Barretenberg, BackendType } from '@aztec/bb.js';

const [src, crs] = process.argv.slice(2);
if (!src || !crs) { console.error('usage: track-assets.mjs <circuit.json> <crs dir>'); process.exit(2); }
const out = new URL('../packages/app/public/track/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const sha = (b) => createHash('sha256').update(b).digest('hex');
const POINTS = 2 ** 16;

const c = JSON.parse(readFileSync(src, 'utf8'));
const circuit = JSON.stringify({ noir_version: c.noir_version, hash: c.hash, abi: c.abi, bytecode: c.bytecode });
writeFileSync(out + 'circuit.json', circuit);
const g1 = readFileSync(crs + '/bn254_g1.dat').subarray(0, POINTS * 64);
const g2 = readFileSync(crs + '/bn254_g2.dat');
writeFileSync(out + 'g1.dat', g1);
writeFileSync(out + 'g2.dat', g2);

const api = await Barretenberg.new({ threads: 1, backend: BackendType.Wasm, skipSrsInit: true });
await api.srsInitSrs({ pointsBuf: new Uint8Array(g1), numPoints: POINTS, g2Point: new Uint8Array(g2) });
const settings = { ipaAccumulation: false, oracleHashType: 'poseidon2', disableZk: false, optimizedSolidityVerifier: false };
const bytecode = gunzipSync(Buffer.from(c.bytecode, 'base64'));
const { bytes: vk } = await api.circuitComputeVk({ circuit: { name: 'r0_track', bytecode, verificationKey: new Uint8Array(0) }, settings });
writeFileSync(out + 'vk.bin', vk);
const stats = await api.circuitStats({ circuit: { name: 'r0_track', bytecode, verificationKey: new Uint8Array(0) }, includeGatesPerOpcode: false, settings });
await api.destroy();
console.log(JSON.stringify({ circuit: sha(circuit), vk: sha(vk), g1: sha(g1), g2: sha(g2), gates: stats.numGates, dyadic: stats.numGatesDyadic }, null, 1));
