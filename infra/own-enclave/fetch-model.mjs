// Downloads the model weights once and keeps them only if their SHA-256 matches the pinned value.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
const { MODEL_URL, MODEL_SHA256, MODEL_PATH } = process.env;
if (!MODEL_URL || !/^[0-9a-f]{64}$/.test(MODEL_SHA256 ?? '') || !MODEL_PATH) { console.error('MODEL_URL, MODEL_SHA256 (pinned) and MODEL_PATH are required'); process.exit(1); }
const sum = (f) => new Promise((res, rej) => { const h = createHash('sha256'); fs.createReadStream(f).on('data', (c) => h.update(c)).on('end', () => res(h.digest('hex'))).on('error', rej); });
if (fs.existsSync(MODEL_PATH) && (await sum(MODEL_PATH)) === MODEL_SHA256) { console.log('model present and verified'); process.exit(0); }
const tmp = MODEL_PATH + '.part';
const r = await fetch(MODEL_URL);
if (!r.ok || !r.body) { console.error('download failed', r.status); process.exit(1); }
const out = fs.createWriteStream(tmp);
for await (const c of r.body) out.write(c);
await new Promise((res) => out.end(res));
const got = await sum(tmp);
if (got !== MODEL_SHA256) { fs.rmSync(tmp); console.error('weights hash mismatch: ' + got); process.exit(1); }
fs.renameSync(tmp, MODEL_PATH);
console.log('model downloaded and verified');
