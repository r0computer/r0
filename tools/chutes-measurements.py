#!/usr/bin/env python3
# Regenerates packages/attest/src/chutesMeasurements.ts from a saved copy of
# https://api.chutes.ai/servers/tdx/measurements. Review the diff before committing (the list is unsigned).
# Usage: curl -s https://api.chutes.ai/servers/tdx/measurements > /tmp/m/tdx.json && python3 -I tools/chutes-measurements.py /tmp/m/tdx.json DATE
import json, sys
L = json.load(open(sys.argv[1])); date = sys.argv[2]
rows = []
for e in L:
    r = {k: e[k].lower() for k in ('mrtd', 'rtmr0', 'rtmr1', 'rtmr2', 'rtmr3')}
    r.update(version=e['version'], name=e['name'], gpus=e.get('expected_gpus') or [], gpuCount=e.get('gpu_count'))
    rows.append(r)
src = open('packages/attest/src/chutesMeasurements.ts').read().split('export const CHUTES_MEASUREMENTS_READ')[0]
src = src.replace(src[src.index('read ') + 5:src.index('read ') + 15], date)
open('packages/attest/src/chutesMeasurements.ts', 'w').write(src + f"export const CHUTES_MEASUREMENTS_READ = '{date}';\nexport const CHUTES_MEASUREMENTS: ChutesMeasurement[] = " + json.dumps(rows, indent=0).replace('\n', '') + ';\n')
